// The configured GitHub host (`github_host` from GET /api/settings) escaped
// into the same URL checks the server runs.
const esc = (host: string) => host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function githubPrUrlRe(host: string): RegExp {
    return new RegExp(`^https?:\\/\\/${esc(host)}\\/[^/]+\\/[^/]+\\/pull\\/\\d+(?:[/?#].*)?$`, 'i');
}

export function githubRepoUrlRe(host: string): RegExp {
    return new RegExp(`^https:\\/\\/${esc(host)}\\/([^/]+)\\/([^/]+?)(?:\\.git)?\\/?$`, 'i');
}
