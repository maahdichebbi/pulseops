package com.pulseops.exception;

/** A check already holds the lease on this monitor; mapped to 409 Conflict. */
public class CheckInProgressException extends RuntimeException {
    public CheckInProgressException(String message) {
        super(message);
    }
}
