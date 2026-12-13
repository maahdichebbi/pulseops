package com.pulseops;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;

// Scheduling is enabled only by config/SchedulingConfig, so app.scheduling.enabled=false
// really turns it off (tests, or an API-only replica). Do not add @EnableScheduling here.
@SpringBootApplication
public class PulseOpsApplication {

    public static void main(String[] args) {
        SpringApplication.run(PulseOpsApplication.class, args);
    }
}
