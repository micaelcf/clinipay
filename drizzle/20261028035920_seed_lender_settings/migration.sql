-- Kill switches start enabled for the four lenders.
INSERT INTO "lender_setting" ("lender", "enabled") VALUES
  ('AURORA', true),
  ('BOREAL', true),
  ('CEDRO', true),
  ('DUNA', true)
ON CONFLICT ("lender") DO NOTHING;
