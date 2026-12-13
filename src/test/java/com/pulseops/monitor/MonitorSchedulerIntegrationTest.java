package com.pulseops.monitor;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.BooleanSupplier;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Concurrency and lease-ownership guarantees of {@link MonitorScheduler},
 * exercised through its real entry points (tick(), MonitorService) against real Postgres.
 *
 * The HTTP layer is mocked so each test controls exactly when a check "finishes"
 * (via latches) and can interleave user actions or other workers in between.
 * Scheduling is disabled in the test profile: tick() runs only when a test calls it.
 */
@SpringBootTest
@Testcontainers
@ActiveProfiles("test")
class MonitorSchedulerIntegrationTest {

    @Container
    static PostgreSQLContainer<?> postgres =
            new PostgreSQLContainer<>("postgres:16-alpine");

    @DynamicPropertySource
    static void configureProperties(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url",      postgres::getJdbcUrl);
        registry.add("spring.datasource.username", postgres::getUsername);
        registry.add("spring.datasource.password", postgres::getPassword);
    }

    @Autowired MonitorScheduler scheduler;
    @Autowired MonitorService   monitorService;
    @Autowired JdbcTemplate     jdbc;

    @MockitoBean HttpCheckExecutor executor;

    /** Latches created by a test; all released in @AfterEach so no worker thread stays blocked. */
    private final List<CountDownLatch> releases = new CopyOnWriteArrayList<>();

    @BeforeEach
    void cleanDatabase() {
        jdbc.execute("TRUNCATE users RESTART IDENTITY CASCADE");
    }

    @AfterEach
    void releaseBlockedWorkers() {
        releases.forEach(CountDownLatch::countDown);
    }

    // ── A1: claiming is atomic ────────────────────────────────────────────────

    @Test
    void concurrentTicks_neverCheckTheSameMonitorTwice() throws Exception {
        long userId = insertUser();
        int monitorCount = 200;
        for (int i = 0; i < monitorCount; i++) {
            insertDueMonitor(userId);
        }

        Map<Long, AtomicInteger> executions = new ConcurrentHashMap<>();
        when(executor.execute(any())).thenAnswer(inv -> {
            Monitor m = inv.getArgument(0);
            executions.computeIfAbsent(m.getId(), k -> new AtomicInteger()).incrementAndGet();
            return CheckResult.success(m.getId(), 200, 5);
        });

        // 8 "scheduler replicas" ticking at the same moment, repeatedly.
        int replicas = 8;
        CyclicBarrier startTogether = new CyclicBarrier(replicas);
        List<Throwable> tickErrors = new CopyOnWriteArrayList<>();
        List<Thread> threads = new ArrayList<>();
        for (int r = 0; r < replicas; r++) {
            Thread t = new Thread(() -> {
                try {
                    startTogether.await();
                    for (int i = 0; i < 40; i++) {
                        scheduler.tick();
                    }
                } catch (Throwable e) {
                    tickErrors.add(e);   // an exception in a plain Thread is otherwise invisible
                }
            });
            threads.add(t);
            t.start();
        }
        for (Thread t : threads) {
            t.join();
        }

        boolean allFinished = pollFor(Duration.ofSeconds(30),
                () -> countMonitors("last_status = 'UP' AND check_status = 'IDLE'") == monitorCount);

        assertThat(tickErrors).as("tick() threw").isEmpty();
        // Duplicates first: they are the root cause; a stuck row is only a symptom.
        assertThat(executions.entrySet())
                .as("monitors checked more than once")
                .filteredOn(e -> e.getValue().get() > 1)
                .isEmpty();
        assertThat(executions)
                .as("monitors never checked; states: %s", jdbc.queryForList(
                        "SELECT check_status, enabled, last_status, count(*) FROM monitors "
                                + "WHERE last_status IS NULL GROUP BY 1, 2, 3"))
                .hasSize(monitorCount);
        assertThat(allFinished)
                .as("monitors left RUNNING: %d", countMonitors("check_status = 'RUNNING'"))
                .isTrue();
    }

    // ── A2: finishing a check never overwrites user edits ─────────────────────

    @Test
    void pauseDuringRunningCheck_isNotOverwrittenWhenCheckFinishes() throws Exception {
        long userId = insertUser();
        long monitorId = insertDueMonitor(userId);
        BlockingChecks checks = blockingChecks(1);

        scheduler.tick();
        checks.awaitStarted(0);

        monitorService.pause(monitorId, userId);   // user acts while the check is in flight

        checks.release(0);
        awaitTrue(Duration.ofSeconds(10), () -> "IDLE".equals(column(monitorId, "check_status")));

        assertThat(column(monitorId, "enabled")).as("pause must survive the check").isEqualTo(false);
        assertThat(column(monitorId, "last_status")).as("the check result is still recorded").isEqualTo("UP");
    }

    // ── A2/A3: a worker that lost its lease cannot clobber the new owner ──────

    @Test
    void staleWorker_afterLeaseExpiry_doesNotOverwriteTheNewClaim() throws Exception {
        long userId = insertUser();
        long monitorId = insertDueMonitor(userId);
        BlockingChecks checks = blockingChecks(2);

        scheduler.tick();                          // worker A claims
        checks.awaitStarted(0);

        // A is "stuck" past its lease; the next tick legitimately reclaims the monitor.
        // (1 hour, not 1 second: the DB clock (Docker VM) and JVM clock can drift apart.)
        jdbc.update("UPDATE monitors SET claimed_until = now() - interval '1 hour' WHERE id = ?", monitorId);
        scheduler.tick();                          // worker B claims
        checks.awaitStarted(1);
        UUID tokenB = (UUID) column(monitorId, "claim_token");

        checks.release(0);                         // A finally finishes

        // B still owns the monitor: A must neither reset it to IDLE nor drop B's lease.
        boolean clobbered = pollFor(Duration.ofSeconds(2), () ->
                !"RUNNING".equals(column(monitorId, "check_status"))
                        || !tokenB.equals(column(monitorId, "claim_token")));
        assertThat(clobbered).as("stale worker A overwrote B's claim").isFalse();
        assertThat(checkResultCount(monitorId)).as("stale result is discarded").isZero();

        checks.release(1);                         // B finishes normally
        awaitTrue(Duration.ofSeconds(10), () -> "IDLE".equals(column(monitorId, "check_status")));
        assertThat(checkResultCount(monitorId)).isEqualTo(1);
    }

    // ── A2: "Check now" does not race a running scheduled check ───────────────

    @Test
    void checkNow_whileScheduledCheckRunning_isRejected() throws Exception {
        long userId = insertUser();
        long monitorId = insertDueMonitor(userId);
        BlockingChecks checks = blockingChecks(1);

        scheduler.tick();
        checks.awaitStarted(0);

        assertThatThrownBy(() -> monitorService.checkNow(monitorId, userId))
                .hasMessageContaining("already running");

        checks.release(0);
        awaitTrue(Duration.ofSeconds(10), () -> "IDLE".equals(column(monitorId, "check_status")));
        verify(executor, times(1)).execute(any());
    }

    @Test
    void checkNow_onIdleMonitor_recordsResultAndReleasesLease() {
        long userId = insertUser();
        long monitorId = insertDueMonitor(userId);
        when(executor.execute(any())).thenAnswer(inv ->
                CheckResult.failure(monitorId, 503, 12, "HTTP 503"));

        MonitorResponse response = monitorService.checkNow(monitorId, userId);

        assertThat(response.lastStatus()).isEqualTo(Monitor.LastStatus.DOWN);
        assertThat(column(monitorId, "check_status")).isEqualTo("IDLE");
        assertThat(column(monitorId, "claim_token")).isNull();
        assertThat(column(monitorId, "consecutive_failures")).isEqualTo(1);
        assertThat(checkResultCount(monitorId)).isEqualTo(1);
    }

    // ── Helpers ───────────────────────────────────────────────────────────────

    /** Executor mock whose n-th invocation blocks until released by the test. */
    private BlockingChecks blockingChecks(int n) {
        BlockingChecks checks = new BlockingChecks(n);
        releases.addAll(checks.release);
        AtomicInteger calls = new AtomicInteger();
        when(executor.execute(any())).thenAnswer(inv -> {
            Monitor m = inv.getArgument(0);
            int i = calls.getAndIncrement();
            if (i < n) {
                checks.started.get(i).countDown();
                checks.release.get(i).await(15, TimeUnit.SECONDS);
            }
            return CheckResult.success(m.getId(), 200, 5);
        });
        return checks;
    }

    private static final class BlockingChecks {
        final List<CountDownLatch> started = new ArrayList<>();
        final List<CountDownLatch> release = new ArrayList<>();

        BlockingChecks(int n) {
            for (int i = 0; i < n; i++) {
                started.add(new CountDownLatch(1));
                release.add(new CountDownLatch(1));
            }
        }

        void awaitStarted(int i) throws InterruptedException {
            assertThat(started.get(i).await(10, TimeUnit.SECONDS))
                    .as("check #%d never started", i).isTrue();
        }

        void release(int i) {
            release.get(i).countDown();
        }
    }

    private long insertUser() {
        return jdbc.queryForObject(
                "INSERT INTO users(email, password_hash) VALUES (?, ?) RETURNING id", Long.class,
                "sched+" + UUID.randomUUID() + "@example.com",
                "$2a$10$dummyhashXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX");
    }

    /** A monitor that is due now. target_ip is set so the scheduler skips the GeoIP backfill. */
    private long insertDueMonitor(long userId) {
        return jdbc.queryForObject("""
                INSERT INTO monitors(user_id, name, url, target_ip, next_check_at)
                VALUES (?, 'test', 'https://example.com', '93.184.215.14', now() - interval '1 hour')
                RETURNING id
                """, Long.class, userId);
    }

    private Object column(long monitorId, String column) {
        return jdbc.queryForObject("SELECT " + column + " FROM monitors WHERE id = ?", Object.class, monitorId);
    }

    private long countMonitors(String where) {
        return jdbc.queryForObject("SELECT count(*) FROM monitors WHERE " + where, Long.class);
    }

    private long checkResultCount(long monitorId) {
        return jdbc.queryForObject("SELECT count(*) FROM check_results WHERE monitor_id = ?", Long.class, monitorId);
    }

    private static void awaitTrue(Duration timeout, BooleanSupplier condition) throws InterruptedException {
        assertThat(pollFor(timeout, condition)).as("condition not met within %s", timeout).isTrue();
    }

    /** Polls until the condition holds (returns true) or the timeout passes (returns false). */
    private static boolean pollFor(Duration timeout, BooleanSupplier condition) throws InterruptedException {
        long deadline = System.nanoTime() + timeout.toNanos();
        while (System.nanoTime() < deadline) {
            if (condition.getAsBoolean()) {
                return true;
            }
            Thread.sleep(50);
        }
        return condition.getAsBoolean();
    }
}
