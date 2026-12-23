import { Star } from "@/components/star";
import styles from "./auth.module.css";

export function Brand() {
  return (
    <div className={styles.brand}>
      <Star size={18} />
      <span>Northstar</span>
    </div>
  );
}

/** Mensagens de erro do Better Auth traduzidas para pt-BR. */
export function messageFor(code: string | undefined, fallback = "Não foi possível concluir. Tente de novo."): string {
  switch (code) {
    case "INVALID_EMAIL_OR_PASSWORD":
      return "E-mail ou senha incorretos.";
    case "PASSWORD_TOO_SHORT":
      return "A senha precisa ter pelo menos 12 caracteres.";
    case "PASSWORD_TOO_LONG":
      return "A senha pode ter no máximo 128 caracteres.";
    case "PASSWORD_COMPROMISED":
      return "Essa senha já apareceu em vazamentos de dados. Escolha outra.";
    case "USER_ALREADY_EXISTS":
    case "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL":
      return "Já existe uma conta com esse e-mail.";
    case "EMAIL_PASSWORD_SIGN_UP_DISABLED":
      return "O cadastro está fechado.";
    case "INVALID_CODE":
    case "INVALID_TWO_FACTOR_CODE":
      return "Código inválido. Confira o app autenticador e tente de novo.";
    case "INVALID_BACKUP_CODE":
      return "Código de recuperação inválido.";
    case "TOO_MANY_ATTEMPTS":
    case "TOO_MANY_REQUESTS":
      return "Muitas tentativas. Aguarde alguns minutos.";
    default:
      return fallback;
  }
}
