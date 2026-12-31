import type { CSSProperties } from 'react';

/** Estimated size factor for a team tag in the narrow header columns (about 3.7em wide). Used by packs with a look. */
export function tagFit(tag = ''): CSSProperties {
  let width = 0;
  for (const char of tag) width += char > '\u2e7f' ? 1.2 : /[MW]/i.test(char) ? .95 : .72;
  const fit = width <= 3.7 ? 1 : width <= 6 ? 3.7 / width : Math.max(.5, Math.min(.85, 7 / width));
  return { '--tag-fit': Number(fit.toFixed(3)) } as CSSProperties;
}
