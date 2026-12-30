WITH deliveries AS (
    SELECT
        if(timestamp >= toStartOfDay(now()) - INTERVAL 7 DAY, 'latest', 'previous') AS period,
        coalesce(properties.notes_delivery_path, 'unknown') AS path,
        properties.notes_latency_status AS timing,
        properties.notes_delivery AS delivery,
        toFloat64OrNull(toString(properties.duration_ms)) AS length_ms,
        toFloat64OrNull(toString(properties.notes_first_delivery_latency_ms)) AS first_ms,
        toFloat64OrNull(toString(properties.notes_complete_delivery_latency_ms)) AS complete_ms
    FROM events
    WHERE event = 'meeting_completed'
        AND properties.environment = 'production'
        AND properties.surface = 'discord'
        AND properties.event_version = 3
        AND timestamp >= toStartOfDay(now()) - INTERVAL 14 DAY
        AND timestamp < toStartOfDay(now())
)
SELECT
    period, path, delivery, timing,
    arrayJoin(['all', multiIf(length_ms >= 3600000, '60m_plus',
        length_ms > 0, 'under_60m', 'unknown')]) AS recording_length,
    count() AS completions,
    countIf(timing IN ('measured', 'partial') AND first_ms >= 0) AS first_n,
    countIf(timing IN ('measured', 'partial') AND first_ms > 60000) AS first_over_60s,
    if(first_n > 0,
        round(quantileIf(0.50)(first_ms, timing IN ('measured', 'partial') AND first_ms >= 0)), NULL) AS first_p50_ms,
    if(first_n > 0,
        round(quantileIf(0.95)(first_ms, timing IN ('measured', 'partial') AND first_ms >= 0)), NULL) AS first_p95_ms,
    countIf(timing = 'measured' AND complete_ms >= first_ms AND first_ms >= 0) AS complete_n,
    if(complete_n > 0,
        round(quantileIf(0.50)(complete_ms, timing = 'measured' AND complete_ms >= first_ms AND first_ms >= 0)), NULL) AS complete_p50_ms,
    if(complete_n > 0,
        round(quantileIf(0.95)(complete_ms, timing = 'measured' AND complete_ms >= first_ms AND first_ms >= 0)), NULL) AS complete_p95_ms
FROM deliveries
GROUP BY period, path, delivery, timing, recording_length
ORDER BY period, path, delivery, timing, recording_length = 'all' DESC, recording_length
LIMIT 250
