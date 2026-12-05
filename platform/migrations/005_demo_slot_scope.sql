-- Seeded seller agents select available slots before publishing meetup options.
-- Keep explicitly restricted credentials outside the demo profile unchanged.
UPDATE credentials SET scopes = json_insert(scopes, '$[#]', 'meetup-slots:read')
WHERE kind = 'agent' AND user_id = '10000000-0000-4000-8000-000000000002'
  AND scopes = '["listings:read","negotiations:read","negotiations:write","deals:read","meetups:read","meetup-options:write"]';
