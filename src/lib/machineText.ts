/**
 * For fields that hold machine values (server addresses, user names, model names, a password
 * while it is shown): no automatic capitalization, correction or spell checking. macOS applies
 * them as you type, and would turn a NAS user name "nas" into "Nas".
 */
export const MACHINE_TEXT = { autoCapitalize: "off", autoCorrect: "off", spellCheck: false } as const;
