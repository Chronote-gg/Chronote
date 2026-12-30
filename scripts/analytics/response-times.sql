WITH samples AS (
    SELECT
        if(timestamp >= toStartOfDay(now()) - INTERVAL 7 DAY, 'latest', 'previous') AS period,
        properties.surface AS surface,
        properties.layer AS layer,
        properties.view AS app_view,
        properties.operation AS operation,
        properties.outcome AS outcome,
        coalesce(toFloat64OrNull(toString(properties.sample_rate)), 1) AS sample_rate,
        toFloat64OrNull(toString(properties.duration_ms)) AS ms
    FROM events
    WHERE event = 'response_time_measured'
        AND properties.environment = 'production'
        AND properties.event_version = 1
        AND timestamp >= toStartOfDay(now()) - INTERVAL 14 DAY
        AND timestamp < toStartOfDay(now())
)
SELECT
    layer, surface, app_view, operation, sample_rate,
    countIf(period = 'latest') AS attempts,
    countIf(period = 'latest' AND outcome = 'success') AS successes,
    countIf(period = 'latest' AND outcome = 'error') AS errors,
    countIf(period = 'latest' AND outcome = 'cancelled') AS cancellations,
    if(countIf(period = 'latest' AND outcome = 'success') > 0,
        round(quantileIf(0.50)(ms, period = 'latest' AND outcome = 'success')), NULL) AS p50_ms,
    if(countIf(period = 'latest' AND outcome = 'success') > 0,
        round(quantileIf(0.95)(ms, period = 'latest' AND outcome = 'success')), NULL) AS p95_ms,
    countIf(period = 'latest' AND outcome = 'success' AND ms > 2000) AS over_2s,
    round(sumIf((ms - 2000) / sample_rate, period = 'latest' AND outcome = 'success' AND ms > 2000) / 1000, 1) AS estimated_excess_seconds,
    countIf(period = 'previous') AS prior_attempts,
    countIf(period = 'previous' AND outcome = 'success') AS prior_successes,
    countIf(period = 'previous' AND outcome = 'error') AS prior_errors,
    countIf(period = 'previous' AND outcome = 'cancelled') AS prior_cancellations,
    if(countIf(period = 'previous' AND outcome = 'success') > 0,
        round(quantileIf(0.50)(ms, period = 'previous' AND outcome = 'success')), NULL) AS prior_p50_ms,
    if(countIf(period = 'previous' AND outcome = 'success') > 0,
        round(quantileIf(0.95)(ms, period = 'previous' AND outcome = 'success')), NULL) AS prior_p95_ms
FROM samples
WHERE ms >= 0 AND sample_rate > 0 AND sample_rate <= 1 AND outcome IN ('success', 'error', 'cancelled')
GROUP BY layer, surface, app_view, operation, sample_rate
ORDER BY layer, estimated_excess_seconds DESC, p95_ms DESC, operation, app_view
LIMIT 5000
