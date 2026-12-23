export interface SemVer {
  major: number;
  minor: number;
  patch: number;
}

export function parseSemVer(version: string): SemVer | null {
  const cleaned = version.trim().replace(/^v/, '');
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/.exec(cleaned);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  };
}

export function compareSemVer(a: SemVer, b: SemVer): number {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  return a.patch - b.patch;
}

function satisfiesComparator(version: SemVer, comparator: string): boolean {
  const token = comparator.trim();
  if (!token || token === '*') return true;

  if (token.startsWith('^')) {
    const base = parseSemVer(token.slice(1));
    if (!base) return false;
    if (compareSemVer(version, base) < 0) return false;
    if (base.major > 0) {
      return version.major === base.major;
    }
    if (base.minor > 0) {
      return version.major === 0 && version.minor === base.minor;
    }
    return version.major === 0 && version.minor === 0 && version.patch === base.patch;
  }

  if (token.startsWith('~')) {
    const base = parseSemVer(token.slice(1));
    if (!base) return false;
    return (
      compareSemVer(version, base) >= 0 &&
      version.major === base.major &&
      version.minor === base.minor
    );
  }

  const opMatch = /^(>=|<=|>|<|=)?\s*(.+)$/.exec(token);
  if (!opMatch) return false;
  const op = opMatch[1] ?? '=';
  const target = parseSemVer(opMatch[2]);
  if (!target) return false;

  const cmp = compareSemVer(version, target);
  switch (op) {
    case '>=':
      return cmp >= 0;
    case '<=':
      return cmp <= 0;
    case '>':
      return cmp > 0;
    case '<':
      return cmp < 0;
    case '=':
      return cmp === 0;
    default:
      return false;
  }
}

/**
 * Checks whether a semantic version satisfies a range expression
 * (supports space-separated AND comparators and `||` OR groups).
 */
export function satisfiesRange(version: string, range: string): boolean {
  const parsed = parseSemVer(version);
  if (!parsed) return false;

  const orGroups = range.split('||').map((g) => g.trim());
  return orGroups.some((group) => {
    if (!group) return false;
    const comparators = group.split(/\s+/);
    return comparators.every((comp) => satisfiesComparator(parsed, comp));
  });
}
