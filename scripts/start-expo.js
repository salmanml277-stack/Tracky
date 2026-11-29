// Hide Expo's floating developer Tools button during the normal Tracky preview.
// Launch Expo directly with `npx expo start` when you need the device Dev Menu.
process.env.EXPO_NO_DEV_MENU = '1';

const args = process.argv.slice(2);
process.argv = [process.argv[0], require.resolve('expo/bin/cli'), 'start', ...args];
require('expo/bin/cli');
