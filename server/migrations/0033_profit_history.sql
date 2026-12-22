-- The profit page needs running totals by the day they were read. Start that history from
-- what has already been read: Flipkart's service charges and Amazon's transfers from the
-- responses still kept, and Amazon campaign spend from its latest figures.
INSERT OR IGNORE INTO market_facts (firm, platform, kind, key, data, at)
SELECT c.firm, 'flipkart', 'service-charges', date(c.created_at, '+330 minutes'),
  json_object(
    'total', ROUND(-CAST(json_extract(c.body, '$.bifurcation_summary_list[#-1].bifurcation_details.service.services.total') AS REAL), 2),
    'due', json((SELECT json_group_object(json_extract(p.value, '$.payment_date'),
        ROUND(-CAST(json_extract(c.body, '$.bifurcation_summary_list[' || p.key || '].bifurcation_details.service.services.total') AS REAL), 2))
      FROM json_each(c.body, '$.payments') p
      WHERE json_extract(c.body, '$.bifurcation_summary_list[' || p.key || '].event') = 'PAYOUT_TRIGGERED'))),
  c.created_at
FROM captures c
WHERE c.id IN (SELECT MAX(id) FROM captures WHERE api_url LIKE '%/fetchOutstandingPaymentDetails%' GROUP BY firm)
  AND json_valid(c.body) AND json_extract(c.body, '$.bifurcation_summary_list[#-1].bifurcation_details.service') IS NOT NULL;

INSERT OR IGNORE INTO market_facts (firm, platform, kind, key, data, at)
SELECT c.firm, 'amazon', 'pay-transfer',
  date(json_extract(t.value, '$.fundTransferDateMessage.substitutions.transferDate.dateEpochMillis') / 1000, 'unixepoch', '+330 minutes')
    || '#' || json_extract(t.value, '$.accountGroup.accountType'),
  json_object('net', ROUND(json_extract(t.value, '$.amount.amount'), 2)), c.created_at
FROM captures c, json_each(CASE WHEN json_valid(c.body) THEN c.body ELSE '[]' END) t
WHERE c.api_url LIKE '%/payments/api/fund-transfer%'
  AND json_extract(t.value, '$.fundTransferDateMessage.substitutions.transferDate.dateEpochMillis') IS NOT NULL;

INSERT OR IGNORE INTO market_facts (firm, platform, kind, key, data, at)
SELECT firm, platform, 'ad-spend', date(at, '+330 minutes') || '#' || key,
  json_object('spend', json_extract(data, '$.spend'), 'start', json_extract(data, '$.start')), at
FROM market_facts WHERE platform = 'amazon' AND kind = 'ads-campaign' AND json_extract(data, '$.spend') > 0;
