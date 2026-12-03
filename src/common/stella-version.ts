/**
 * The running backend's version, set from the deployment manifest by
 * deploy.sh: <semver>-<run>-g<sha>. 'dev' means the service is running
 * outside a scripted deploy. GET /version and MCP whoami both report it.
 */
export function stellaVersion(): string {
  return process.env.STELLA_VERSION || 'dev';
}
