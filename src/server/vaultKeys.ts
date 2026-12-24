export const accessMessages = {
  deviceKey: 'This vault needs a device key. Choose another vault. This reader cannot import keys or recovery words.',
  version: 'This server requires a different client version. Check the server requirements.',
};

export function vaultRestriction(status: number, code: unknown) {
  if (status === 426 && code === 'client_outdated') return 'version';
  if (status === 409 && code === 'key_required') return 'deviceKey';
}
