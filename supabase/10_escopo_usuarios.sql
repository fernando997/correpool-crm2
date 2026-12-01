-- ============================================================
-- 10_escopo_usuarios.sql  —  Admin com visão restrita por closer
-- Rodar no Supabase SQL Editor. Idempotente (pode rodar de novo).
-- ============================================================
-- IDs de closers (users.id), separados por vírgula, como em vendedor_vinculado.
--   ver_somente_vendedores: o usuário só vê os leads desses closers (ex.: Marcus → Kelly)
--   ocultar_vendedores:     o usuário não vê os leads desses closers (ex.: Juliano → sem a Kelly)
-- A restrição vale nas telas do CRM; não é uma trava de banco.

ALTER TABLE users ADD COLUMN IF NOT EXISTS ver_somente_vendedores TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS ocultar_vendedores TEXT;

-- Conferência:
-- SELECT nome, tipo, ver_somente_vendedores, ocultar_vendedores FROM users
-- WHERE ver_somente_vendedores IS NOT NULL OR ocultar_vendedores IS NOT NULL;
