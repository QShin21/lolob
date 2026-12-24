import type { PatchOp } from './remote';

type Path = PatchOp[0];
const object = (v: unknown): v is Record<string | number, unknown> => v !== null && typeof v === 'object';

function check(key: unknown) {
  if (typeof key === 'string' ? ['__proto__', 'prototype', 'constructor'].includes(key)
    : typeof key !== 'number' || !Number.isSafeInteger(key) || key < 0) throw new Error('差量路径无效');
}

export function diff(prev: unknown, next: unknown): PatchOp[] {
  const ops: PatchOp[] = [];
  function visit(a: unknown, b: unknown, path: Path) {
    if (a === b) return;
    if (!object(a) || !object(b) || Array.isArray(a) !== Array.isArray(b) || (Array.isArray(a) && a.length !== b.length)) {
      ops.push(b === undefined ? [path] : [path, b]);
      return;
    }
    if (Array.isArray(a)) {
      for (let i = 0; i < a.length; i++) visit(a[i], b[i], [...path, i]);
      return;
    }
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      check(key);
      visit(Object.hasOwn(a, key) ? a[key] : undefined, Object.hasOwn(b, key) ? b[key] : undefined, [...path, key]);
    }
  }
  visit(prev, next, []);
  return ops;
}

export function applyPatch<T>(target: T, ops: PatchOp[]): T {
  let result: unknown = target;
  const copied = new WeakSet<object>();
  function update(node: unknown, [path, value]: PatchOp, index: number): unknown {
    if (index === path.length) return value;
    const key = path[index];
    check(key);
    if (!object(node) || (Array.isArray(node) ? typeof key !== 'number' || key >= node.length : typeof key !== 'string')) throw new Error('差量目标无效');
    const old = Object.hasOwn(node, key) ? node[key] : undefined;
    const child = update(old, [path, value], index + 1);
    if (old === child) return node;
    const copy = (copied.has(node) ? node : Array.isArray(node) ? node.slice() : { ...node }) as Record<string | number, unknown>;
    copied.add(copy);
    if (child === undefined) delete copy[key];
    else copy[key] = child;
    return copy;
  }
  for (const op of ops) {
    if (!Array.isArray(op[0]) || op[0].length > 128 || (op.length !== 1 && op.length !== 2)) throw new Error('差量无效');
    result = update(result, op, 0);
  }
  return result as T;
}
