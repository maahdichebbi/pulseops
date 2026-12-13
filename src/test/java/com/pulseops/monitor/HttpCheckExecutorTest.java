package com.pulseops.monitor;

import com.pulseops.exception.SsrfException;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.io.IOException;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.Executors;

import com.sun.net.httpserver.HttpServer;

import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assertions.assertTimeoutPreemptively;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.when;

/**
 * Unit tests for HttpCheckExecutor — no network, no Testcontainers.
 *
 * The executor must never throw. All errors (SSRF, timeout, network) must be
 * captured and returned as a failed CheckResult. This test proves that
 * contract for the SSRF case.
 *
 * Live HTTP round-trip behaviour is covered by manual smoke tests after boot.
 */
@ExtendWith(MockitoExtension.class)
class HttpCheckExecutorTest {

    @Mock
    private SsrfValidator ssrfValidator;

    private HttpCheckExecutor executor;

    @BeforeEach
    void setUp() {
        executor = new HttpCheckExecutor(ssrfValidator);
    }

    /**
     * When SsrfValidator blocks a URL, execute() must:
     * - return a failure CheckResult (never throw)
     * - leave statusCode null (no HTTP response was made)
     * - include "SSRF:" in the errorDetail
     */
    @Test
    void execute_whenSsrfBlocked_returnsFailureResult_neverThrows() {
        when(ssrfValidator.resolveAndValidate(anyString()))
                .thenThrow(new SsrfException("Blocked: loopback address"));

        Monitor monitor = new Monitor();
        monitor.setUrl("http://127.0.0.1:8080/health");
        monitor.setTimeoutSeconds(5);

        CheckResult result = executor.execute(monitor);

        assertThat(result).isNotNull();
        assertThat(result.isSuccess()).isFalse();
        assertThat(result.getStatusCode()).isNull();
        assertThat(result.getErrorDetail()).startsWith("SSRF: Blocked:");
    }

    /**
     * When SsrfValidator throws a generic RuntimeException (unexpected error),
     * execute() must still return a failure result, never propagate the exception.
     */
    @Test
    void execute_whenUnexpectedErrorOccurs_returnsFailureResult_neverThrows() {
        when(ssrfValidator.resolveAndValidate(anyString()))
                .thenThrow(new RuntimeException("DNS resolution failed"));

        Monitor monitor = new Monitor();
        monitor.setUrl("http://does-not-exist.example.com/");
        monitor.setTimeoutSeconds(5);

        CheckResult result = executor.execute(monitor);

        assertThat(result.isSuccess()).isFalse();
        assertThat(result.getStatusCode()).isNull();
        assertThat(result.getErrorDetail()).contains("RuntimeException");
    }

    /**
     * Proves execute() completes a real HTTP GET without hitting restricted-header errors.
     */
    @Test
    void execute_liveHttp200_returnsSuccessResult() throws Exception {
        var server = com.sun.net.httpserver.HttpServer.create(
                new java.net.InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/health", exchange -> {
            byte[] body = "OK".getBytes();
            exchange.sendResponseHeaders(200, body.length);
            exchange.getResponseBody().write(body);
            exchange.close();
        });
        server.start();

        try {
            int port = server.getAddress().getPort();
            when(ssrfValidator.resolveAndValidate(anyString()))
                    .thenReturn(java.util.List.of(java.net.InetAddress.getByName("127.0.0.1")));

            Monitor monitor = new Monitor();
            monitor.setUrl("http://127.0.0.1:" + port + "/health");
            monitor.setTimeoutSeconds(5);

            CheckResult result = executor.execute(monitor);

            assertThat(result.isSuccess()).isTrue();
            assertThat(result.getStatusCode()).isEqualTo(200);
            assertThat(result.getLatencyMs()).isNotNull();
        } finally {
            server.stop(0);
        }
    }

    // ── Overall deadline (lease safety) ───────────────────────────────────────

    /**
     * Every hop of a redirect chain shares ONE deadline = the monitor's timeout.
     * Previously each hop got the full timeout, so 6 hops x 30s could outlive the
     * scheduler's 90s lease and let a second worker run the same monitor.
     */
    @Test
    void execute_slowRedirectChain_failsWithinOverallTimeout() throws Exception {
        HttpServer server = startServer();
        server.createContext("/hop", exchange -> {
            int n = Integer.parseInt(exchange.getRequestURI().getPath().substring("/hop/".length()));
            sleep(700);
            if (n < 5) {
                exchange.getResponseHeaders().add("Location", "/hop/" + (n + 1));
                exchange.sendResponseHeaders(302, -1);
            } else {
                exchange.sendResponseHeaders(200, -1);
            }
            exchange.close();
        });

        try {
            allowAllUrls();
            Monitor monitor = monitorFor(server, "/hop/0", 2);   // 6 hops x 700ms = 4.2s > 2s

            CheckResult result = executor.execute(monitor);

            assertThat(result.isSuccess()).isFalse();
            assertThat(result.getLatencyMs()).as("total time across all hops").isLessThan(3_000);
        } finally {
            server.stop(0);
        }
    }

    /**
     * A target that sends headers and then trickles its body forever must not pin a
     * worker thread: the verdict depends only on the status line, so the executor must
     * stop reading once headers arrive. (The request timeout does not cover the body.)
     */
    @Test
    void execute_endlessSlowBody_returnsOnceHeadersArrive() throws Exception {
        HttpServer server = startServer();
        server.createContext("/drip", exchange -> {
            exchange.sendResponseHeaders(200, 0);              // chunked, never-ending body
            try (OutputStream body = exchange.getResponseBody()) {
                for (int i = 0; i < 100; i++) {                // ~20s of dripping
                    body.write('x');
                    body.flush();
                    sleep(200);
                }
            } catch (IOException clientWentAway) {
                // expected once the executor stops reading
            }
        });

        try {
            allowAllUrls();
            Monitor monitor = monitorFor(server, "/drip", 2);

            CheckResult result = assertTimeoutPreemptively(Duration.ofSeconds(5),
                    () -> executor.execute(monitor));

            assertThat(result.isSuccess()).isTrue();
            assertThat(result.getStatusCode()).isEqualTo(200);
        } finally {
            server.stop(0);
        }
    }

    private static HttpServer startServer() throws IOException {
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.setExecutor(Executors.newCachedThreadPool());
        server.start();
        return server;
    }

    private void allowAllUrls() throws Exception {
        when(ssrfValidator.resolveAndValidate(anyString()))
                .thenReturn(List.of(InetAddress.getByName("127.0.0.1")));
    }

    private static Monitor monitorFor(HttpServer server, String path, int timeoutSeconds) {
        Monitor monitor = new Monitor();
        monitor.setUrl("http://127.0.0.1:" + server.getAddress().getPort() + path);
        monitor.setTimeoutSeconds(timeoutSeconds);
        return monitor;
    }

    private static void sleep(long millis) {
        try {
            Thread.sleep(millis);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }
}
