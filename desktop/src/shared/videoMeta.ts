// Text shown under a video title. Kept away from component files so tests can import it without JSX.

// Some sites return a bare "更新至" with no episode count. Showing the half label reads like a bug, so drop it.
export function displayRemarks(remarks: string | undefined): string | undefined {
  if (!remarks) return undefined
  const trimmed = remarks.trim()
  return /^更新(至)?(\s*0?集?)?$/.test(trimmed) ? undefined : trimmed
}
