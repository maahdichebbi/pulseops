package com.pulseops.monitor;

import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * Data access layer for monitors.
 *
 * Every query is scoped to a userId — users never see each other's monitors.
 * The service layer calls findByIdAndUserId() for single-entity operations;
 * if the monitor doesn't exist OR belongs to someone else, it returns empty
 * and the service throws ResourceNotFoundException (404 not 403).
 */
public interface MonitorRepository extends JpaRepository<Monitor, Long> {

    /**
     * Paginated list of all monitors owned by a user.
     * Used by GET /api/v1/monitors.
     * idx_mon_user_id anchors this query.
     */
    Page<Monitor> findByUserId(Long userId, Pageable pageable);

    /**
     * Fetch a single monitor that belongs to userId.
     * Returns empty if the id doesn't exist OR if it belongs to another user.
     * Callers turn empty into 404 — never 403.
     */
    Optional<Monitor> findByIdAndUserId(Long id, Long userId);

    /**
     * Count monitors owned by userId.
     * Used to enforce the max-20-monitors-per-user quota before saving a new one.
     */
    long countByUserId(Long userId);

    /**
     * Poll for monitors due for a check, locking them to prevent duplicate concurrent execution.
     *
     * Combines two partial indexes:
     * 1. idx_mon_next_check: IDLE monitors whose scheduled check time has arrived.
     * 2. idx_mon_lease_expired: RUNNING monitors whose lease expired (crashed worker recovery).
     *
     * FOR UPDATE SKIP LOCKED ensures that if multiple scheduler threads/replicas query
     * simultaneously, each claims a disjoint set without blocking.
     */
    @Query(value = """
        SELECT * FROM monitors
        WHERE (
            (enabled = TRUE AND check_status = 'IDLE' AND next_check_at <= :now)
            OR
            (enabled = TRUE AND check_status = 'RUNNING' AND claimed_until <= :now)
        )
        ORDER BY next_check_at ASC
        LIMIT :limit
        FOR UPDATE SKIP LOCKED
        """, nativeQuery = true)
    List<Monitor> findClaimCandidates(@Param("now") Instant now, @Param("limit") int limit);

    // ── Lease-guarded writes ──────────────────────────────────────────────────
    //
    // A check runs for seconds while users (pause/edit), other workers (lease reclaim)
    // and "Check now" may change the same row. So the scheduler never saves its stale
    // Monitor object back. It writes only its own columns, and only while it still owns
    // the lease (WHERE claim_token = :token). 0 rows updated = lease lost or monitor
    // deleted, and the caller must discard its result.

    /**
     * Claims one monitor for an on-demand check, unless another check holds a live lease.
     * Paused monitors can still be checked on demand.
     *
     * @return 1 if claimed, 0 if a check is already running (or the monitor is not owned)
     */
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query(value = """
        UPDATE monitors
           SET check_status = 'RUNNING', claim_token = :token, claimed_until = :leaseUntil
         WHERE id = :id AND user_id = :userId
           AND (check_status = 'IDLE' OR claimed_until <= :now)
        """, nativeQuery = true)
    int claimById(@Param("id") Long id, @Param("userId") Long userId, @Param("token") UUID token,
                  @Param("leaseUntil") Instant leaseUntil, @Param("now") Instant now);

    /**
     * Records a check outcome and releases the lease in one statement.
     * consecutive_failures is computed in SQL (no read-modify-write race), and
     * next_check_at uses the *current* interval, so an edit made during the check counts.
     */
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query(value = """
        UPDATE monitors
           SET last_status          = :lastStatus,
               last_checked_at      = :checkedAt,
               last_response_ms     = :latencyMs,
               consecutive_failures = CASE WHEN :success THEN 0 ELSE consecutive_failures + 1 END,
               check_status         = 'IDLE',
               claim_token          = NULL,
               claimed_until        = NULL,
               next_check_at        = CAST(:now AS timestamptz) + make_interval(mins => interval_minutes),
               updated_at           = :now
         WHERE id = :id AND claim_token = :token
        """, nativeQuery = true)
    int releaseWithResult(@Param("id") Long id, @Param("token") UUID token,
                          @Param("success") boolean success, @Param("lastStatus") String lastStatus,
                          @Param("checkedAt") Instant checkedAt, @Param("latencyMs") Integer latencyMs,
                          @Param("now") Instant now);

    /** Releases the lease without recording a result (error path). */
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query(value = """
        UPDATE monitors
           SET check_status  = 'IDLE',
               claim_token   = NULL,
               claimed_until = NULL,
               next_check_at = CAST(:now AS timestamptz) + make_interval(mins => interval_minutes),
               updated_at    = :now
         WHERE id = :id AND claim_token = :token
        """, nativeQuery = true)
    int release(@Param("id") Long id, @Param("token") UUID token, @Param("now") Instant now);

    /** One-time GeoIP backfill for monitors created before V5; never overwrites existing data. */
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query(value = """
        UPDATE monitors
           SET target_ip = :ip, geo_country = :country, geo_city = :city, geo_lat = :lat, geo_lon = :lon
         WHERE id = :id AND target_ip IS NULL
        """, nativeQuery = true)
    int backfillGeo(@Param("id") Long id, @Param("ip") String ip, @Param("country") String country,
                    @Param("city") String city, @Param("lat") Double lat, @Param("lon") Double lon);
}
