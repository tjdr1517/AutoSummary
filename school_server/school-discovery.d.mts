export function discoverSchoolServers(knownUrls?: string[], options?: { ca?: string; schoolHostname?: string }): Promise<{ url: string; name: string }[]>
