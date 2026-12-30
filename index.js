/**
 * @format
 */

// React Native's own URL misreads paths that contain '@' or ':' and resolves '/path' against
// the base's path, so link previews would check a different host than the one fetched.
import 'react-native-url-polyfill/auto';
import { AppRegistry } from 'react-native';
import App from './App';
import { name as appName } from './app.json';

AppRegistry.registerComponent(appName, () => App);
