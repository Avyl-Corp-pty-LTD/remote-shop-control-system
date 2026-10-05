-- Enabling pgTAP in migrations is intentional test-infrastructure foundation and is expected in development/shared environments unless architecture changes later.
create extension if not exists pgtap with schema extensions;
