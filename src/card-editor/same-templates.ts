/*
 * #646: the card editor keeps its builds until something they read changes, compared by
 * identity. Every time the borrowed dashboards had been read the templates were collected
 * again - new objects, nearly always with the same content - and everything was built twice.
 * Here a template with the content it had before is handed back as the object it was.
 */

const isPlain = (value: object): boolean => {
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

/**
 * Whether two values hold the same, in the same order. Symbol keys count, since a template's
 * view values, shared types and own defaults ride on them. Each pair is looked at once, so a
 * value that holds itself, or one block shared by many places, is not walked for ever.
 */
export function sameContent(a: unknown, b: unknown, seen = new Map<object, Set<object>>()): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  // Anything but config - a Date, a Map - keeps its content where its keys do not show it.
  if (!Array.isArray(a) && !(isPlain(a) && isPlain(b))) return false;
  const met = seen.get(a);
  if (met?.has(b)) return true;
  if (met) met.add(b);
  else seen.set(a, new Set([b]));
  const keys = Reflect.ownKeys(a);
  const others = Reflect.ownKeys(b);
  return (
    keys.length === others.length &&
    keys.every((key, index) => key === others[index] && sameContent(Reflect.get(a, key), Reflect.get(b, key), seen))
  );
}

/**
 * The new collection with each template that has not changed as the object it was before -
 * or the previous collection itself when none has, and none came or went.
 */
export function keepSameTemplates<T>(
  previous: Record<string, T> | undefined,
  next: Record<string, T>,
): Record<string, T> {
  if (!previous || previous === next) return next;
  const names = Object.keys(next);
  const before = Object.keys(previous);
  let same = names.length === before.length;
  // No prototype, as the collections themselves have none: a template may be called __proto__.
  const out: Record<string, T> = Object.create(null);
  names.forEach((name, index) => {
    const known = Object.prototype.hasOwnProperty.call(previous, name) && sameContent(previous[name], next[name]);
    out[name] = known ? previous[name] : next[name];
    if (!known || before[index] !== name) same = false;
  });
  return same ? previous : out;
}
