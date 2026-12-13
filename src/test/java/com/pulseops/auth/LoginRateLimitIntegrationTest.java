package com.pulseops.auth;

import com.pulseops.user.UserRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * Integration tests for Phase 7 hardening:
 * - Per-IP login rate limiting (6th attempt in 60s returns 429 Too Many Requests)
 * - Clean ApiError 400 responses on malformed JSON & invalid path parameter types
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@Testcontainers
@ActiveProfiles("test")
@TestPropertySource(properties = "app.rate-limit.login.enabled=true")
class LoginRateLimitIntegrationTest {

    @Container
    static PostgreSQLContainer<?> postgres =
            new PostgreSQLContainer<>("postgres:16-alpine");

    @DynamicPropertySource
    static void configureProperties(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url",      postgres::getJdbcUrl);
        registry.add("spring.datasource.username", postgres::getUsername);
        registry.add("spring.datasource.password", postgres::getPassword);
    }

    @Autowired WebApplicationContext context;
    @Autowired UserRepository        userRepository;

    @Value("${local.server.port}")
    int port;

    /** Docker-network address of the Caddy container, as Nginx appends it to X-Forwarded-For. */
    private static final String CADDY_IP = "172.18.0.5";

    private final HttpClient http = HttpClient.newHttpClient();

    MockMvc mockMvc;

    @BeforeEach
    void setUp() {
        mockMvc = MockMvcBuilders
                .webAppContextSetup(context)
                .apply(SecurityMockMvcConfigurers.springSecurity())
                .build();
        userRepository.deleteAll();
    }

    @Test
    void login_exceeding5AttemptsPerMinute_returns429ApiError() throws Exception {
        String loginBody = """
                {"email":"nobody@example.com","password":"WrongPassword1!"}
                """.trim();

        for (int i = 0; i < 5; i++) {
            mockMvc.perform(post("/api/v1/auth/login")
                            .contentType(MediaType.APPLICATION_JSON)
                            .content(loginBody))
                    .andExpect(status().isUnauthorized());
        }

        // 6th attempt must be rate-limited before hitting AuthService
        mockMvc.perform(post("/api/v1/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(loginBody))
                .andExpect(status().isTooManyRequests())
                .andExpect(jsonPath("$.status").value(429))
                .andExpect(jsonPath("$.error").value("Too Many Requests"))
                .andExpect(jsonPath("$.message").value("Too many login attempts. Please try again later."));
    }

    @Test
    void malformedJson_returns400ApiError() throws Exception {
        mockMvc.perform(post("/api/v1/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{bad json"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.status").value(400))
                .andExpect(jsonPath("$.error").value("Bad Request"))
                .andExpect(jsonPath("$.message").value("Malformed JSON request body"));
    }

    @Test
    void invalidPathParamType_returns400ApiError() throws Exception {
        // Register + login from a different IP header? Rate limit is per remoteAddr; use register + login
        // with a custom remoteAddr so the previous test's 127.0.0.1 quota doesn't block this login.
        mockMvc.perform(post("/api/v1/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"email":"edge@example.com","password":"Password1!"}
                                """.trim()))
                .andExpect(status().isCreated());

        String token = mockMvc.perform(post("/api/v1/auth/login")
                        .with(req -> { req.setRemoteAddr("10.20.30.40"); return req; })
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"email":"edge@example.com","password":"Password1!"}
                                """.trim()))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString()
                .replaceAll(".*\"token\":\"([^\"]+)\".*", "$1");

        mockMvc.perform(get("/api/v1/monitors/not-a-number")
                        .header("Authorization", "Bearer " + token))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.status").value(400))
                .andExpect(jsonPath("$.message").value("Invalid parameter value for 'id'"));
    }

    // ── Real-client IP behind the Caddy -> Nginx proxy chain ─────────────────
    //
    // These tests use real HTTP (not MockMvc) because MockMvc bypasses Tomcat,
    // and the client-IP resolution happens in Tomcat's RemoteIpValve
    // (server.forward-headers-strategy=native). The test client connects from
    // 127.0.0.1, which the valve treats as an internal proxy, i.e. it plays Nginx.

    @Test
    void behindProxy_eachClientHasItsOwnBucket() throws Exception {
        String clientA = "203.0.113.10, " + CADDY_IP;
        String clientB = "203.0.113.20, " + CADDY_IP;

        for (int i = 0; i < 5; i++) {
            assertThat(loginViaProxy(clientA)).isEqualTo(401);
        }
        assertThat(loginViaProxy(clientA)).isEqualTo(429);

        // Before the fix every client shared the proxy's bucket, so B was locked out too.
        assertThat(loginViaProxy(clientB)).isEqualTo(401);
    }

    @Test
    void behindProxy_forgedLeftmostForwardedFor_doesNotEscapeTheBucket() throws Exception {
        // The attacker controls only the leftmost entries; the entry appended by the
        // trusted proxy (203.0.113.30) is the real client. The valve reads right-to-left,
        // so rotating the forged prefix must not yield a fresh bucket.
        for (int i = 0; i < 5; i++) {
            String forged = "198.51.100." + i + ", 203.0.113.30, " + CADDY_IP;
            assertThat(loginViaProxy(forged)).isEqualTo(401);
        }
        assertThat(loginViaProxy("198.51.100.99, 203.0.113.30, " + CADDY_IP)).isEqualTo(429);
    }

    private int loginViaProxy(String xForwardedFor) throws Exception {
        HttpRequest request = HttpRequest.newBuilder()
                .uri(URI.create("http://localhost:" + port + "/api/v1/auth/login"))
                .header("Content-Type", "application/json")
                .header("X-Forwarded-For", xForwardedFor)
                .POST(HttpRequest.BodyPublishers.ofString(
                        "{\"email\":\"nobody@example.com\",\"password\":\"WrongPassword1!\"}"))
                .build();
        return http.send(request, HttpResponse.BodyHandlers.discarding()).statusCode();
    }
}
