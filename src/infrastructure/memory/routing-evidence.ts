// Revalidate both ends when counting. Unsent replies, cancelled sources, topic
// changes and uncertain tool availability must not become automatic fixes.
export const routingSignals = `corrected AS (
 SELECT bad.source, CASE WHEN EXISTS (
   SELECT 1 FROM json_each(bad.candidates) WHERE value=wanted.thread
 ) THEN 'improvement:selection' ELSE 'improvement:candidate' END AS issue
 FROM review_routing fix JOIN review_routing bad ON bad.source=fix.wrong
 JOIN turn_reviews f ON f.source=fix.source JOIN turn_reviews b ON b.source=bad.source
 JOIN family_messages m ON m.id=bad.source
 JOIN family_messages target ON target.id=fix.target
 JOIN turn_reviews original ON original.source=target.id AND original.delivery='accepted'
 JOIN family_messages c ON c.id=fix.source
 JOIN thread_members actual ON actual.message_id=m.id
 JOIN thread_members answer ON answer.message_id='answer:'||m.event_id AND answer.thread=actual.thread
 JOIN thread_members wanted ON wanted.message_id=target.id AND wanted.thread<>actual.thread
 JOIN thread_members quote ON quote.message_id='answer:'||target.event_id AND quote.thread=wanted.thread
 JOIN thread_members correction ON correction.message_id=c.id AND correction.thread=wanted.thread
 WHERE bad.candidates IS NOT NULL AND b.delivery='accepted' AND f.delivery='accepted'
 AND b.route IN ('read','respond') AND b.effect IN ('none','other')
 AND f.release=?3 AND f.effect IN ('none','other','question')
 AND target.at BETWEEN ?1 AND m.at AND c.at BETWEEN m.at AND ?2
 GROUP BY bad.source HAVING count(DISTINCT wanted.thread)=1
 ), resumed AS (
 SELECT r.source,CASE WHEN x.month<>p.month THEN 'improvement:restore'
 WHEN r.effect='none' AND r.asset_result IS NULL AND r.observed IS NOT NULL
 AND json_type(r.observed,'$.assets') IS NULL THEN 'improvement:offer' END AS issue
 FROM review_routing v JOIN turn_reviews r ON v.source=r.source
 JOIN family_messages m ON m.id=r.source
 JOIN family_messages u ON u.id=v.origin
 JOIN thread_members t ON t.message_id=m.id
 JOIN thread_members original ON original.message_id=u.id AND original.thread=t.thread
 JOIN thread_members a ON a.message_id='answer:'||u.event_id AND a.thread=t.thread
 JOIN turn_reviews prior ON prior.source=u.id
 JOIN monthly_references p ON p.source=prior.source AND p.origin=p.source
 LEFT JOIN monthly_references x ON x.source=r.source
 WHERE r.expected='assets' AND r.delivery='accepted' AND r.route IN ('read','respond')
 AND r.effect IN ('none','other') AND r.analysis_criteria=?5 AND prior.analysis_criteria=?5
 AND prior.release=?3 AND prior.delivery='accepted' AND prior.asset_result IN ('available','limited')
 AND u.at BETWEEN ?1 AND m.at AND m.at<=?2
 ), routing_signals AS (
 SELECT * FROM corrected
 UNION ALL SELECT * FROM resumed WHERE issue IS NOT NULL AND source NOT IN (SELECT source FROM corrected)
 )`;
