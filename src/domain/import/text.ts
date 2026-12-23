/** Normalização de textos de extrato — sem dependências de Node (usada também no navegador). */
export function normalizeText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** Padrão sugerido ao corrigir uma categoria: a descrição sem números e datas. */
export function suggestPattern(description: string): string {
  return normalizeText(description)
    .replace(/\d+([.,/]\d+)*/g, " ")
    .replace(/[*#]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
}
