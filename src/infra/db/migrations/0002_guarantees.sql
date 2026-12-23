-- Garantias no banco.

-- 1. Σ amount_cents por evento = 0, verificado no COMMIT (restrição adiada).
CREATE OR REPLACE FUNCTION ns_check_entry_balanced() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  e uuid;
  s bigint;
  n integer;
BEGIN
  IF TG_OP = 'DELETE' THEN e := OLD.entry_id; ELSE e := NEW.entry_id; END IF;
  IF NOT EXISTS (SELECT 1 FROM entry WHERE id = e) THEN RETURN NULL; END IF;
  SELECT COALESCE(SUM(amount_cents), 0), COUNT(*) INTO s, n FROM posting WHERE entry_id = e;
  IF s <> 0 OR n < 2 THEN
    RAISE EXCEPTION 'Evento % não fecha (soma %, % lançamentos)', e, s, n USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.entry_id <> NEW.entry_id THEN
    SELECT COALESCE(SUM(amount_cents), 0) INTO s FROM posting WHERE entry_id = OLD.entry_id;
    IF s <> 0 THEN RAISE EXCEPTION 'Evento % não fecha', OLD.entry_id USING ERRCODE = '23514'; END IF;
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER posting_balanced
  AFTER INSERT OR UPDATE OR DELETE ON posting
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION ns_check_entry_balanced();
--> statement-breakpoint

-- 2. Lançamento: mesmo dono do evento e da conta; cartão exige fatura do próprio cartão.
CREATE OR REPLACE FUNCTION ns_check_posting() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  acc record;
  ent_owner text;
  inv_card uuid;
BEGIN
  SELECT owner_id, subtype INTO acc FROM ledger_account WHERE id = NEW.ledger_account_id;
  SELECT owner_id INTO ent_owner FROM entry WHERE id = NEW.entry_id;
  IF acc.owner_id IS DISTINCT FROM NEW.owner_id OR ent_owner IS DISTINCT FROM NEW.owner_id THEN
    RAISE EXCEPTION 'Lançamento com dono inconsistente' USING ERRCODE = '42501';
  END IF;
  IF acc.subtype = 'credit_card' THEN
    IF NEW.invoice_id IS NULL THEN
      RAISE EXCEPTION 'Lançamento em cartão exige fatura' USING ERRCODE = '23514';
    END IF;
    SELECT card_account_id INTO inv_card FROM invoice WHERE id = NEW.invoice_id;
    IF inv_card IS DISTINCT FROM NEW.ledger_account_id THEN
      RAISE EXCEPTION 'Fatura de outro cartão' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.invoice_id IS NOT NULL THEN
    RAISE EXCEPTION 'Fatura só em lançamento de cartão' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER posting_checks BEFORE INSERT OR UPDATE ON posting
  FOR EACH ROW EXECUTE FUNCTION ns_check_posting();
--> statement-breakpoint

-- 3. Ciclo fechado: só descrição e notas mudam; reclassificar categoria troca a
--    conta de despesa sem mudar o valor. Quitar itens de acerto (settled_by) é permitido.
CREATE OR REPLACE FUNCTION ns_cycle_closed(c uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$ SELECT EXISTS (SELECT 1 FROM cycle WHERE id = c AND status = 'closed') $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION ns_guard_entry() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF ns_cycle_closed(NEW.cycle_id) THEN
      RAISE EXCEPTION 'Ciclo fechado: reabra para lançar' USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
  ELSIF TG_OP = 'DELETE' THEN
    IF ns_cycle_closed(OLD.cycle_id) THEN
      RAISE EXCEPTION 'Ciclo fechado: reabra para excluir' USING ERRCODE = '55000';
    END IF;
    RETURN OLD;
  END IF;
  IF ns_cycle_closed(OLD.cycle_id) OR ns_cycle_closed(NEW.cycle_id) THEN
    IF (NEW.date, NEW.cycle_id, NEW.kind, NEW.status, NEW.source, NEW.deleted_at, NEW.refund_of_entry_id,
        NEW.installment_plan_id, NEW.installment_number, NEW.recurrence_id, NEW.owner_id, NEW.is_salary)
       IS DISTINCT FROM
       (OLD.date, OLD.cycle_id, OLD.kind, OLD.status, OLD.source, OLD.deleted_at, OLD.refund_of_entry_id,
        OLD.installment_plan_id, OLD.installment_number, OLD.recurrence_id, OLD.owner_id, OLD.is_salary) THEN
      RAISE EXCEPTION 'Ciclo fechado: só categoria e descrição podem mudar' USING ERRCODE = '55000';
    END IF;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER entry_closed_cycle BEFORE INSERT OR UPDATE OR DELETE ON entry
  FOR EACH ROW EXECUTE FUNCTION ns_guard_entry();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION ns_guard_posting() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  c uuid;
  old_kind text;
  new_kind text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    SELECT cycle_id INTO c FROM entry WHERE id = OLD.entry_id;
  ELSE
    SELECT cycle_id INTO c FROM entry WHERE id = NEW.entry_id;
  END IF;
  IF c IS NULL OR NOT ns_cycle_closed(c) THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION 'Ciclo fechado: reabra para alterar lançamentos' USING ERRCODE = '55000';
  END IF;
  IF (NEW.entry_id, NEW.amount_cents, NEW.invoice_id, NEW.settle_mode, NEW.owner_id)
     IS DISTINCT FROM (OLD.entry_id, OLD.amount_cents, OLD.invoice_id, OLD.settle_mode, OLD.owner_id) THEN
    RAISE EXCEPTION 'Ciclo fechado: valores não podem mudar' USING ERRCODE = '55000';
  END IF;
  IF NEW.ledger_account_id <> OLD.ledger_account_id THEN
    SELECT kind INTO old_kind FROM ledger_account WHERE id = OLD.ledger_account_id;
    SELECT kind INTO new_kind FROM ledger_account WHERE id = NEW.ledger_account_id;
    IF NOT (old_kind = new_kind AND old_kind IN ('expense', 'income')) THEN
      RAISE EXCEPTION 'Ciclo fechado: só a categoria pode mudar' USING ERRCODE = '55000';
    END IF;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER posting_closed_cycle BEFORE INSERT OR UPDATE OR DELETE ON posting
  FOR EACH ROW EXECUTE FUNCTION ns_guard_posting();
--> statement-breakpoint

-- 4. Estorno: Σ estornada ≤ valor original (verificado no COMMIT).
CREATE OR REPLACE FUNCTION ns_check_refund_cap() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  orig uuid;
  original_total bigint;
  refunded bigint;
BEGIN
  SELECT refund_of_entry_id INTO orig FROM entry WHERE id = NEW.entry_id;
  IF orig IS NULL THEN RETURN NULL; END IF;
  SELECT COALESCE(SUM(p.amount_cents), 0) INTO original_total
    FROM posting p WHERE p.entry_id = orig AND p.amount_cents > 0;
  SELECT COALESCE(SUM(p.amount_cents), 0) INTO refunded
    FROM posting p JOIN entry e ON e.id = p.entry_id
    WHERE e.refund_of_entry_id = orig AND e.deleted_at IS NULL AND e.status <> 'discarded' AND p.amount_cents > 0;
  IF refunded > original_total THEN
    RAISE EXCEPTION 'Estornos (%) passam do valor da compra (%)', refunded, original_total USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER posting_refund_cap
  AFTER INSERT OR UPDATE ON posting
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION ns_check_refund_cap();
--> statement-breakpoint

-- 5. Evento e ciclo do mesmo dono.
CREATE OR REPLACE FUNCTION ns_check_entry_owner() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM cycle WHERE id = NEW.cycle_id AND owner_id = NEW.owner_id) THEN
    RAISE EXCEPTION 'Ciclo de outro dono' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER entry_owner BEFORE INSERT OR UPDATE ON entry
  FOR EACH ROW EXECUTE FUNCTION ns_check_entry_owner();
