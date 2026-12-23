-- Reforços da auditoria nº 2 (run-2, hunter-ledger / hunter-authz).

-- 1. Ocorrências de recorrência já existentes ganham a data original (nova coluna da 0003).
UPDATE entry SET recurrence_date = date WHERE recurrence_id IS NOT NULL AND recurrence_date IS NULL;
--> statement-breakpoint

-- 2. Estorno aponta para um evento real.
ALTER TABLE entry ADD CONSTRAINT entry_refund_of_fk FOREIGN KEY (refund_of_entry_id) REFERENCES entry(id);
--> statement-breakpoint

-- 3. Vínculos do evento (ciclo, estorno, parcelamento, recorrência) sempre do mesmo dono.
CREATE OR REPLACE FUNCTION ns_check_entry_owner() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM cycle WHERE id = NEW.cycle_id AND owner_id = NEW.owner_id) THEN
    RAISE EXCEPTION 'Ciclo de outro dono' USING ERRCODE = '42501';
  END IF;
  IF NEW.refund_of_entry_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM entry WHERE id = NEW.refund_of_entry_id AND owner_id = NEW.owner_id) THEN
    RAISE EXCEPTION 'Estorno de outro dono' USING ERRCODE = '42501';
  END IF;
  IF NEW.installment_plan_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM installment_plan WHERE id = NEW.installment_plan_id AND owner_id = NEW.owner_id) THEN
    RAISE EXCEPTION 'Parcelamento de outro dono' USING ERRCODE = '42501';
  END IF;
  IF NEW.recurrence_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM recurrence WHERE id = NEW.recurrence_id AND owner_id = NEW.owner_id) THEN
    RAISE EXCEPTION 'Recorrência de outro dono' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint

-- 4. Ciclo fechado: mover um lançamento para fora de um evento de ciclo fechado também é barrado.
CREATE OR REPLACE FUNCTION ns_guard_posting() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  c_new uuid;
  c_old uuid;
  old_kind text;
  new_kind text;
BEGIN
  IF TG_OP <> 'INSERT' THEN SELECT cycle_id INTO c_old FROM entry WHERE id = OLD.entry_id; END IF;
  IF TG_OP <> 'DELETE' THEN SELECT cycle_id INTO c_new FROM entry WHERE id = NEW.entry_id; END IF;
  IF NOT ((c_old IS NOT NULL AND ns_cycle_closed(c_old)) OR (c_new IS NOT NULL AND ns_cycle_closed(c_new))) THEN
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
