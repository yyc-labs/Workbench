import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'dev.workbench.remote',
  appName: 'Workbench Remote',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
  },
  plugins: {
    CapacitorSQLite: {
      iosDatabaseLocation: 'Library/CapacitorDatabase',
      androidIsEncryption: true,
      iosIsEncryption: true,
      iosKeychainPrefix: 'workbench-remote',
    },
  },
}

export default config
