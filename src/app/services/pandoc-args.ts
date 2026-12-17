/**
 * Mirrors `definesVar` but for top-level pandoc flags (e.g. `--pdf-engine`).
 * Matches both `--flag value` and `--flag=value` forms.
 */
export function definesArg(extras: string[], flag: string): boolean {
    const long = `--${flag}`
    const equals = `${long}=`
    for (const arg of extras) {
        if (arg === long || arg.startsWith(equals)) return true
    }
    return false
}
