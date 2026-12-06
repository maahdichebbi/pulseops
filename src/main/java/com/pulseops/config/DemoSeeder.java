package com.pulseops.config;

import com.pulseops.incident.Incident;
import com.pulseops.incident.IncidentRepository;
import com.pulseops.monitor.CreateMonitorRequest;
import com.pulseops.monitor.MonitorResponse;
import com.pulseops.monitor.MonitorService;
import com.pulseops.user.User;
import com.pulseops.user.UserRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.data.domain.PageRequest;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Component;

import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.List;

/**
 * Seeds a public ready-to-explore demo account on startup (disabled in test profile)
 * so recruiters and visitors can inspect a populated dashboard in one click.
 */
@Component
@ConditionalOnProperty(name = "app.demo.enabled", havingValue = "true", matchIfMissing = true)
public class DemoSeeder implements ApplicationRunner {

    private static final Logger log = LoggerFactory.getLogger(DemoSeeder.class);

    static final String DEMO_EMAIL    = "demo@pulseops.dev";
    static final String DEMO_PASSWORD = "DemoPassword1!";
    private static final String FAILING_DEMO_URL = "https://example.com/pulseops-demo-outage";

    private final UserRepository userRepository;
    private final PasswordEncoder passwordEncoder;
    private final MonitorService monitorService;
    private final IncidentRepository incidentRepository;

    public DemoSeeder(UserRepository userRepository,
                      PasswordEncoder passwordEncoder,
                      MonitorService monitorService,
                      IncidentRepository incidentRepository) {
        this.userRepository     = userRepository;
        this.passwordEncoder    = passwordEncoder;
        this.monitorService     = monitorService;
        this.incidentRepository = incidentRepository;
    }

    @Override
    public void run(ApplicationArguments args) {
        User demoUser = userRepository.findByEmail(DEMO_EMAIL).orElseGet(() -> {
            User u = new User();
            u.setEmail(DEMO_EMAIL);
            u.setPasswordHash(passwordEncoder.encode(DEMO_PASSWORD));
            log.info("Created demo user {}", DEMO_EMAIL);
            return userRepository.save(u);
        });

        var existingPage = monitorService.list(demoUser.getId(), PageRequest.of(0, 20));
        if (existingPage.getTotalElements() == 0) {
            List<CreateMonitorRequest> seeds = List.of(
                    new CreateMonitorRequest("GitHub API", "https://api.github.com", 5, 10, 3),
                    new CreateMonitorRequest("Cloudflare DNS", "https://1.1.1.1", 5, 10, 3),
                    new CreateMonitorRequest("Google", "https://www.google.com", 5, 10, 3),
                    new CreateMonitorRequest("Wikipedia", "https://www.wikipedia.org", 5, 10, 3),
                    new CreateMonitorRequest("Payment Webhook", FAILING_DEMO_URL, 5, 10, 1)
            );
            for (CreateMonitorRequest req : seeds) {
                createSafe(demoUser.getId(), req);
            }
            log.info("Seeded {} demo monitors for {}", seeds.size(), DEMO_EMAIL);
        } else {
            boolean hasFailing = existingPage.getContent().stream()
                    .anyMatch(m -> FAILING_DEMO_URL.equals(m.url()));
            if (!hasFailing) {
                createSafe(demoUser.getId(),
                        new CreateMonitorRequest("Payment Webhook", FAILING_DEMO_URL, 5, 10, 1));
            }
        }

        // Seed two past resolved incidents if the demo user has no incident history yet
        var existingIncidents = incidentRepository.findByUserIdOrderByOpenedAtDesc(
                demoUser.getId(), PageRequest.of(0, 1));
        if (existingIncidents.getTotalElements() == 0) {
            List<MonitorResponse> monitors = monitorService.list(
                    demoUser.getId(), PageRequest.of(0, 10)).getContent();
            if (!monitors.isEmpty()) {
                Long firstId = monitors.get(0).id();
                Long secondId = monitors.size() > 1 ? monitors.get(1).id() : firstId;
                Instant now = Instant.now();

                incidentRepository.save(Incident.resolved(
                        firstId,
                        demoUser.getId(),
                        3,
                        "HTTP 502 Bad Gateway",
                        now.minus(6, ChronoUnit.HOURS),
                        now.minus(6, ChronoUnit.HOURS).plus(4, ChronoUnit.MINUTES)
                ));
                incidentRepository.save(Incident.resolved(
                        secondId,
                        demoUser.getId(),
                        3,
                        "Request timed out after 10s",
                        now.minus(2, ChronoUnit.DAYS),
                        now.minus(2, ChronoUnit.DAYS).plus(7, ChronoUnit.MINUTES)
                ));
                log.info("Seeded 2 past resolved incidents for {}", DEMO_EMAIL);
            }
        }
    }

    private void createSafe(Long userId, CreateMonitorRequest req) {
        try {
            monitorService.create(userId, req);
        } catch (Exception e) {
            log.warn("Skipped demo monitor '{}': {}", req.name(), e.getMessage());
        }
    }
}
