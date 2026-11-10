/** Split on commas and whitespace, lowercase, drop empties and repeats, keep order. */
export function parseRunnerLabels(text: string): string[] {
    return [...new Set(text.toLowerCase().split(/[\s,]+/).filter(Boolean))];
}

export const formatRunnerLabels = (labels: string[]): string => labels.join(', ');
