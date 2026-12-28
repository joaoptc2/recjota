-- Token de concorrência do post (ARQUITETURA §18): todo UPDATE em posts soma 1 em
-- lock_version, venha de onde vier (composer, envio, decisão, reagendamento, motor,
-- SQL à mão). O valor que o UPDATE tentar gravar é ignorado: a coluna é interna.
CREATE FUNCTION "posts_bump_lock_version"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.lock_version := OLD.lock_version + 1;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "posts_bump_lock_version" BEFORE UPDATE ON "posts" FOR EACH ROW EXECUTE FUNCTION "posts_bump_lock_version"();
