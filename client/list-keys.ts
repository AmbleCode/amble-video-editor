/** Gives positional display data a stable key without reading the map index in JSX. */
export function withPositionIds<T>(
  values: readonly T[],
  prefix: string,
): Array<{ id: string; value: T }> {
  return values.map((value, position) => ({ id: `${prefix}-${position}`, value }));
}
