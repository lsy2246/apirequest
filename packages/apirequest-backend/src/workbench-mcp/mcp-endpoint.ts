import { ForbiddenException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { getLocalWorkspaceConfig } from 'src/auth/local-workspace/policy';

export const MCP_PATH = '/mcp';
export const isMcpEndpoint = (path: string) =>
  path === MCP_PATH || path === MCP_PATH + '/';

export function getMcpConfig(config: ConfigService) {
  const policy = getLocalWorkspaceConfig(config);
  const url = new URL(MCP_PATH, config.get<string>('VITE_BACKEND_GQL_URL'));
  if (
    policy.allowLAN &&
    (url.protocol !== 'https:' || !policy.origins.includes(url.origin))
  )
    throw new ForbiddenException(
      'LAN MCP requires a same-origin HTTPS deployment',
    );
  return { policy, url: url.href };
}
