package com.pulseops.monitor;

import com.pulseops.incident.IncidentService;
import jakarta.annotation.PreDestroy;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * DB-driven scheduler that polls for monitors due for a check every 10 seconds.
 *
 * Claiming protocol (safe across threads and replicas):
 *   - In ONE transaction: SELECT due monitors ... FOR UPDATE SKIP LOCKED, then mark them
 *     RUNNING with a fresh claim_token and claimed_until = now + lease. The row locks are
 *     held until commit, so two workers can never claim the same row.
 *   - Dispatch to a bounded thread pool.
 *   - On completion, ONE transaction records the result and releases the lease with a
 *     targeted UPDATE ... WHERE claim_token = :myToken. The stale Monitor object loaded
 *     at claim time is never saved back, so user edits made during the check survive.
 *
 * Crash recovery:
 *   - A RUNNING monitor whose claimed_until has passed is eligible for reclaim.
 *   - If the original worker finishes later, its release matches 0 rows (its token is
 *     gone) and its result is discarded instead of clobbering the new owner.
 *
 * Transactions are programmatic (TransactionTemplate) on purpose: tick() and runCheck()
 * call these methods from inside this bean, and such self-calls bypass the proxy that
 * implements @Transactional. That trap is exactly what made the original claim non-atomic.
 */
@Component
public class MonitorScheduler {

    private static final Logger log = LoggerFactory.getLogger(MonitorScheduler.class);

    /**
     * Lease duration. Must exceed the longest possible check: the executor enforces one
     * overall deadline of timeoutSeconds (max 30, DB-enforced) across all redirect hops,
     * which leaves a wide margin for DNS resolution and the result write.
     */
    static final int LEASE_SECONDS = 90;

    /** How many monitors to claim per tick, so one tick cannot starve others. */
    private static final int BATCH_SIZE = 10;

    private final MonitorRepository      monitorRepository;
    private final CheckResultRepository  checkResultRepository;
    private final HttpCheckExecutor      executor;
    private final IncidentService        incidentService;
    private final SsrfValidator          ssrfValidator;
    private final GeoIpService           geoIpService;
    private final TransactionTemplate    tx;

    /** Bounded thread pool, so load cannot create unbounded parallelism. */
    private final ExecutorService threadPool;

    public MonitorScheduler(MonitorRepository monitorRepository,
                            CheckResultRepository checkResultRepository,
                            HttpCheckExecutor executor,
                            IncidentService incidentService,
                            SsrfValidator ssrfValidator,
                            GeoIpService geoIpService,
                            PlatformTransactionManager transactionManager) {
        this.monitorRepository     = monitorRepository;
        this.checkResultRepository = checkResultRepository;
        this.executor              = executor;
        this.incidentService       = incidentService;
        this.ssrfValidator         = ssrfValidator;
        this.geoIpService          = geoIpService;
        this.tx                    = new TransactionTemplate(transactionManager);
        this.threadPool            = Executors.newFixedThreadPool(10);
    }

    @PreDestroy
    public void shutdown() {
        threadPool.shutdownNow();
    }

    // ── Scheduler tick ────────────────────────────────────────────────────────

    /** Claims due monitors and dispatches them; does not wait for checks to finish. */
    @Scheduled(fixedDelay = 10_000)
    public void tick() {
        for (Monitor monitor : claimDueMonitors()) {
            threadPool.submit(() -> runCheck(monitor));
        }
    }

    // ── Claim ─────────────────────────────────────────────────────────────────

    /**
     * Claims up to BATCH_SIZE monitors: due IDLE ones plus RUNNING ones whose lease expired.
     * The SELECT ... FOR UPDATE SKIP LOCKED locks are held until this transaction commits.
     */
    List<Monitor> claimDueMonitors() {
        return tx.execute(status -> {
            Instant now = Instant.now();
            Instant lease = now.plusSeconds(LEASE_SECONDS);
            UUID token = UUID.randomUUID();

            List<Monitor> candidates = monitorRepository.findClaimCandidates(now, BATCH_SIZE);
            for (Monitor m : candidates) {
                m.setCheckStatus(Monitor.CheckStatus.RUNNING);
                m.setClaimToken(token);
                m.setClaimedUntil(lease);
            }
            return monitorRepository.saveAll(candidates);
        });
    }

    /**
     * Claims one owned monitor for an on-demand check.
     * Empty if a check already holds a live lease on it.
     */
    Optional<Monitor> claimForImmediateCheck(Long monitorId, Long userId) {
        return tx.execute(status -> {
            Instant now = Instant.now();
            int claimed = monitorRepository.claimById(
                    monitorId, userId, UUID.randomUUID(), now.plusSeconds(LEASE_SECONDS), now);
            return claimed == 1 ? monitorRepository.findById(monitorId) : Optional.<Monitor>empty();
        });
    }

    // ── Execute + complete ────────────────────────────────────────────────────

    /**
     * Runs the HTTP check for a monitor this worker has claimed, then records the result.
     * Runs outside any transaction: the network call must never hold a DB connection.
     *
     * @return the monitor's fresh state, or empty if the lease was lost (result discarded)
     */
    Optional<Monitor> runCheck(Monitor claimed) {
        CheckResult result = executor.execute(claimed);   // never throws
        try {
            backfillGeoIfMissing(claimed);
            return complete(claimed, result);
        } catch (Exception e) {
            log.error("Error recording result for monitor {}: {}", claimed.getId(), e.getMessage(), e);
            releaseQuietly(claimed);
            return Optional.empty();
        }
    }

    private Optional<Monitor> complete(Monitor claimed, CheckResult result) {
        Optional<Monitor> updated = tx.execute(status -> {
            Instant now = Instant.now();
            int owned = monitorRepository.releaseWithResult(
                    claimed.getId(), claimed.getClaimToken(),
                    result.isSuccess(),
                    (result.isSuccess() ? Monitor.LastStatus.UP : Monitor.LastStatus.DOWN).name(),
                    result.getCheckedAt(), result.getLatencyMs(), now);
            if (owned == 0) {
                return Optional.<Monitor>empty();
            }
            checkResultRepository.save(result);
            return monitorRepository.findById(claimed.getId());
        });

        if (updated.isEmpty()) {
            log.warn("Discarded result for monitor {}: lease lost (reclaimed after expiry, or monitor deleted)",
                    claimed.getId());
            return Optional.empty();
        }

        // Incident detection runs after the result is committed, in its own transaction.
        // It sees the fresh consecutive_failures and current threshold. If it fails, the
        // next check re-evaluates the same state, so a missed transition self-heals.
        try {
            incidentService.handleCheckResult(updated.get(), result);
        } catch (Exception e) {
            log.error("Incident handling failed for monitor {}: {}", claimed.getId(), e.getMessage(), e);
        }
        return updated;
    }

    private void releaseQuietly(Monitor claimed) {
        try {
            tx.executeWithoutResult(status ->
                    monitorRepository.release(claimed.getId(), claimed.getClaimToken(), Instant.now()));
        } catch (Exception e) {
            // The lease expires on its own and the monitor is reclaimed; nothing is stuck forever.
            log.error("Failed to release lease for monitor {}: {}", claimed.getId(), e.getMessage());
        }
    }

    /** Backfills GeoIP once for monitors created before V5. Network I/O, so outside transactions. */
    private void backfillGeoIfMissing(Monitor monitor) {
        if (monitor.getTargetIp() != null) {
            return;
        }
        try {
            var addresses = ssrfValidator.resolveAndValidate(monitor.getUrl());
            if (addresses.isEmpty()) return;
            String ip = addresses.get(0).getHostAddress();
            var geo = geoIpService.lookup(ip);
            tx.executeWithoutResult(status -> monitorRepository.backfillGeo(
                    monitor.getId(), ip,
                    geo.map(GeoIpService.GeoLocation::country).orElse(null),
                    geo.map(GeoIpService.GeoLocation::city).orElse(null),
                    geo.map(GeoIpService.GeoLocation::lat).orElse(null),
                    geo.map(GeoIpService.GeoLocation::lon).orElse(null)));
        } catch (Exception e) {
            log.debug("GeoIP backfill skipped for monitor {}: {}", monitor.getId(), e.getMessage());
        }
    }
}
