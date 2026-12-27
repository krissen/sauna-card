// Defaults of the editor's form fields. ha-form shows an absent key as blank
// (a select) or off (a switch), and sends every shown value back on any edit.
// So each editor shows an absent field at its default, and drops a value equal
// to its default on emit: absent === default, so neither an explicit choice of
// the default nor an edit to another field writes the default into the config,
// and a later change of a default still reaches the user.

export type FormDefaults = Readonly<Record<string, unknown>>;

const same = (a: unknown, b: unknown): boolean =>
  Array.isArray(a) && Array.isArray(b)
    ? a.length === b.length && a.every((v, i) => v === b[i])
    : a === b;

/** The form data: the config with every absent field at its default. */
export function withFormDefaults<T extends object>(
  config: T,
  defaults: FormDefaults,
): T & Record<string, unknown> {
  const out = { ...config } as T & Record<string, unknown>;
  for (const [key, value] of Object.entries(defaults)) {
    // An empty string is how an absent choice used to be written.
    if (out[key] === undefined || out[key] === "") {
      (out as Record<string, unknown>)[key] = Array.isArray(value)
        ? [...value]
        : value;
    }
  }
  return out;
}

/** Mark every patch value that is empty or equal to its field's default for
 * removal. */
export function dropFormDefaults(
  patch: Record<string, unknown>,
  defaults: FormDefaults,
): void {
  for (const [key, value] of Object.entries(defaults)) {
    if (key in patch && (patch[key] === "" || same(patch[key], value))) {
      patch[key] = undefined;
    }
  }
}
