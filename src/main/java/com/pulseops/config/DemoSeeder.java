package com.pulseops.config;

import com.pulseops.monitor.CreateMonitorRequest;
import com.pulseops.monitor.MonitorService;
import com.pulseops.user.User;
import com.pulseops.user.UserRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Component;

import java.util.List;

/**
 * Seeds a public read-to-explore demo account on startup (disabled in test profile)
 * so recruiters and visitors can inspect a populated dashboard in one click.
 */
@Component
@ConditionalOnProperty(name = "app.demo.enabled", havingValue = "true", matchIfMissing = true)
public class DemoSeeder implements ApplicationRunner {

    private static final Logger log = LoggerFactory.getLogger(DemoSeeder.class);

    static final String DEMO_EMAIL    = "demo@pulseops.dev";
    static final String DEMO_PASSWORD = "DemoPassword1!";

    private final UserRepository userRepository;
    private final PasswordEncoder passwordEncoder;
    private final MonitorService monitorService;

    public DemoSeeder(UserRepository userRepository,
                      PasswordEncoder passwordEncoder,
                      MonitorService monitorService) {
        this.userRepository  = userRepository;
        this.passwordEncoder = passwordEncoder;
        this.monitorService  = monitorService;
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

        // Only seed monitors on first boot when the demo user has none
        var existing = monitorService.list(demoUser.getId(),
                org.springframework.data.domain.PageRequest.of(0, 1));
        if (existing.getTotalElements() > 0) {
            return;
        }

        List<CreateMonitorRequest> seeds = List.of(
                new CreateMonitorRequest("GitHub API", "https://api.github.com", 5, 10, 3),
                new CreateMonitorRequest("Cloudflare DNS", "https://1.1.1.1", 5, 10, 3),
                new CreateMonitorRequest("Google", "https://www.google.com", 5, 10, 3),
                new CreateMonitorRequest("Wikipedia", "https://www.wikipedia.org", 5, 10, 3)
        );

        for (CreateMonitorRequest req : seeds) {
            try {
                monitorService.create(demoUser.getId(), req);
            } catch (Exception e) {
                log.warn("Skipped demo monitor '{}': {}", req.name(), e.getMessage());
            }
        }
        log.info("Seeded {} demo monitors for {}", seeds.size(), DEMO_EMAIL);
    }
}
