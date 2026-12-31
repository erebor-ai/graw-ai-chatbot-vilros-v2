// app/voiceflow.server.ts
/**
 * Get Voiceflow API key from environment variables
 * This replaces the database lookup for better performance and cost efficiency
 */
export function getVoiceflowApiKey(): string | null {
  const apiKey = process.env.VOICEFLOW_API_KEY;
  
  if (!apiKey) {
    console.error('VOICEFLOW_API_KEY environment variable not found');
    return null;
  }
  
  return apiKey;
}

/**
 * Get Voiceflow project ID from environment variables
 */
export function getVoiceflowProjectId(): string | null {
  const projectId = process.env.VOICEFLOW_PROJECT_ID;
  
  if (!projectId) {
    console.error('VOICEFLOW_PROJECT_ID environment variable not found');
    return null;
  }
  
  return projectId;
}

/**
 * Validate that the API key is properly formatted
 */
export function validateVoiceflowApiKey(apiKey: string | null): boolean {
  if (!apiKey) return false;
  
  // Voiceflow API keys typically start with "VF.DM" and have a specific format
  return apiKey.startsWith('VF.') && apiKey.length > 10;
}

/**
 * Get the Voiceflow secret (service) key used for the Platform API
 * (analytics + transcripts). Separate from the legacy project key above,
 * which is still needed for runtime (general-runtime) state calls.
 */
export function getVoiceflowSecretKey(): string | null {
  const secretKey = process.env.VOICEFLOW_SECRET_KEY;

  if (!secretKey) {
    console.error('VOICEFLOW_SECRET_KEY environment variable not found');
    return null;
  }

  return secretKey;
}

/**
 * Validate the Platform API secret key. Its format differs from the legacy
 * "VF." project keys, so only check that it is present and non-trivial.
 */
export function validateVoiceflowSecretKey(secretKey: string | null): boolean {
  return !!secretKey && secretKey.length > 10;
}

/**
 * Base URL of the Voiceflow Platform API (US region by default).
 */
export function getVoiceflowPlatformUrl(): string {
  return (process.env.VOICEFLOW_PLATFORM_URL || 'https://realtime-api.voiceflow.com').replace(/\/+$/, '');
}

/**
 * Optional environment alias. Leave unset for projects that have not been
 * migrated to Voiceflow Environments (omit it from requests in that case).
 */
export function getVoiceflowEnvironmentAlias(): string | undefined {
  return process.env.VOICEFLOW_ENVIRONMENT_ALIAS || undefined;
}

/**
 * Call the Voiceflow Platform API with the secret key (Bearer auth).
 * Retries once on HTTP 429, honouring Retry-After (capped at 5s).
 */
export async function voiceflowPlatformFetch(
  path: string,
  secretKey: string,
  init: { method?: string; body?: unknown } = {}
): Promise<Response> {
  const url = `${getVoiceflowPlatformUrl()}${path}`;
  const hasBody = init.body !== undefined;

  const send = () =>
    fetch(url, {
      method: init.method || (hasBody ? 'POST' : 'GET'),
      headers: {
        Authorization: `Bearer ${secretKey}`,
        ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
      },
      body: hasBody ? JSON.stringify(init.body) : undefined,
    });

  let response = await send();

  if (response.status === 429) {
    const retryAfter = parseInt(response.headers.get('Retry-After') || '1', 10);
    const waitMs = Math.min(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 1, 5) * 1000;
    await new Promise((resolve) => setTimeout(resolve, waitMs));
    response = await send();
  }

  return response;
}

/**
 * Validate that the project ID is properly formatted
 */
export function validateVoiceflowProjectId(projectId: string | null): boolean {
  if (!projectId) return false;
  
  // Voiceflow project IDs are typically 24-character hex strings
  return /^[a-f0-9]{24}$/i.test(projectId);
}
