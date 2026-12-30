# Third-party notices

This inventory covers the Mobile application's production npm dependencies,
its locked CocoaPods components, its resolved Android runtime dependencies,
and the reference Argon2 code vendored in the native crypto module.
The final section lists separately credited development tools.

## JavaScript dependencies

Generated from the installed production graph using the repository's pinned license-checker.
Run `python3 scripts/update-mobile-notice.py --check` to verify the table.

<!-- mobile-npm:start -->

| Package | Version | License | Repository |
| --- | --- | --- | --- |
| @babel/code-frame | 7.29.20 | MIT | https://github.com/babel/babel |
| @babel/compat-data | 7.29.17 | MIT | https://github.com/babel/babel |
| @babel/core | 7.29.20 | MIT | https://github.com/babel/babel |
| @babel/generator | 7.29.20 | MIT | https://github.com/babel/babel |
| @babel/helper-annotate-as-pure | 7.29.17 | MIT | https://github.com/babel/babel |
| @babel/helper-compilation-targets | 7.29.17 | MIT | https://github.com/babel/babel |
| @babel/helper-create-class-features-plugin | 7.29.18 | MIT | https://github.com/babel/babel |
| @babel/helper-create-regexp-features-plugin | 7.29.20 | MIT | https://github.com/babel/babel |
| @babel/helper-define-polyfill-provider | 0.6.8 | MIT | https://github.com/babel/babel-polyfills |
| @babel/helper-globals | 7.29.17 | MIT | https://github.com/babel/babel |
| @babel/helper-member-expression-to-functions | 7.29.18 | MIT | https://github.com/babel/babel |
| @babel/helper-module-imports | 7.29.17 | MIT | https://github.com/babel/babel |
| @babel/helper-module-transforms | 7.29.20 | MIT | https://github.com/babel/babel |
| @babel/helper-optimise-call-expression | 7.29.17 | MIT | https://github.com/babel/babel |
| @babel/helper-plugin-utils | 7.29.17 | MIT | https://github.com/babel/babel |
| @babel/helper-remap-async-to-generator | 7.29.17 | MIT | https://github.com/babel/babel |
| @babel/helper-replace-supers | 7.29.17 | MIT | https://github.com/babel/babel |
| @babel/helper-skip-transparent-expression-wrappers | 7.29.17 | MIT | https://github.com/babel/babel |
| @babel/helper-string-parser | 7.29.20 | MIT | https://github.com/babel/babel |
| @babel/helper-validator-identifier | 7.29.20 | MIT | https://github.com/babel/babel |
| @babel/helper-validator-option | 7.29.17 | MIT | https://github.com/babel/babel |
| @babel/helper-wrap-function | 7.29.18 | MIT | https://github.com/babel/babel |
| @babel/helpers | 7.29.20 | MIT | https://github.com/babel/babel |
| @babel/parser | 7.29.20 | MIT | https://github.com/babel/babel |
| @babel/plugin-proposal-export-default-from | 7.29.7 | MIT | https://github.com/babel/babel |
| @babel/plugin-syntax-dynamic-import | 7.8.3 | MIT | https://github.com/babel/babel/tree/master/packages/babel-plugin-syntax-dynamic-import |
| @babel/plugin-syntax-export-default-from | 7.29.7 | MIT | https://github.com/babel/babel |
| @babel/plugin-syntax-flow | 7.29.7 | MIT | https://github.com/babel/babel |
| @babel/plugin-syntax-jsx | 7.29.7 | MIT | https://github.com/babel/babel |
| @babel/plugin-syntax-nullish-coalescing-operator | 7.8.3 | MIT | https://github.com/babel/babel/tree/master/packages/babel-plugin-syntax-nullish-coalescing-operator |
| @babel/plugin-syntax-optional-chaining | 7.8.3 | MIT | https://github.com/babel/babel/tree/master/packages/babel-plugin-syntax-optional-chaining |
| @babel/plugin-syntax-typescript | 7.29.7 | MIT | https://github.com/babel/babel |
| @babel/plugin-transform-async-generator-functions | 7.29.18 | MIT | https://github.com/babel/babel |
| @babel/plugin-transform-async-to-generator | 7.29.17 | MIT | https://github.com/babel/babel |
| @babel/plugin-transform-block-scoping | 7.29.20 | MIT | https://github.com/babel/babel |
| @babel/plugin-transform-class-properties | 7.29.17 | MIT | https://github.com/babel/babel |
| @babel/plugin-transform-classes | 7.29.20 | MIT | https://github.com/babel/babel |
| @babel/plugin-transform-destructuring | 7.29.17 | MIT | https://github.com/babel/babel |
| @babel/plugin-transform-flow-strip-types | 7.29.7 | MIT | https://github.com/babel/babel |
| @babel/plugin-transform-modules-commonjs | 7.29.17 | MIT | https://github.com/babel/babel |
| @babel/plugin-transform-named-capturing-groups-regex | 7.29.17 | MIT | https://github.com/babel/babel |
| @babel/plugin-transform-private-methods | 7.29.17 | MIT | https://github.com/babel/babel |
| @babel/plugin-transform-private-property-in-object | 7.29.17 | MIT | https://github.com/babel/babel |
| @babel/plugin-transform-react-display-name | 7.29.7 | MIT | https://github.com/babel/babel |
| @babel/plugin-transform-react-jsx-self | 7.29.7 | MIT | https://github.com/babel/babel |
| @babel/plugin-transform-react-jsx-source | 7.29.7 | MIT | https://github.com/babel/babel |
| @babel/plugin-transform-react-jsx | 7.29.7 | MIT | https://github.com/babel/babel |
| @babel/plugin-transform-runtime | 7.29.7 | MIT | https://github.com/babel/babel |
| @babel/plugin-transform-typescript | 7.29.9 | MIT | https://github.com/babel/babel |
| @babel/plugin-transform-unicode-property-regex | 7.29.17 | MIT | https://github.com/babel/babel |
| @babel/plugin-transform-unicode-regex | 7.29.17 | MIT | https://github.com/babel/babel |
| @babel/runtime | 7.29.20 | MIT | https://github.com/babel/babel |
| @babel/template | 7.29.17 | MIT | https://github.com/babel/babel |
| @babel/traverse | 7.29.20 | MIT | https://github.com/babel/babel |
| @babel/types | 7.29.20 | MIT | https://github.com/babel/babel |
| @hapi/hoek | 9.3.0 | BSD-3-Clause | https://github.com/hapijs/hoek |
| @hapi/topo | 5.1.0 | BSD-3-Clause | https://github.com/hapijs/topo |
| @isaacs/ttlcache | 1.4.1 | ISC | https://github.com/isaacs/ttlcache |
| @jest/schemas | 29.6.3 | MIT | https://github.com/jestjs/jest |
| @jest/types | 29.6.3 | MIT | https://github.com/jestjs/jest |
| @jridgewell/gen-mapping | 0.3.13 | MIT | https://github.com/jridgewell/sourcemaps |
| @jridgewell/remapping | 2.3.5 | MIT | https://github.com/jridgewell/sourcemaps |
| @jridgewell/resolve-uri | 3.1.2 | MIT | https://github.com/jridgewell/resolve-uri |
| @jridgewell/source-map | 0.3.11 | MIT | https://github.com/jridgewell/sourcemaps |
| @jridgewell/sourcemap-codec | 1.6.0 | MIT | https://github.com/jridgewell/sourcemaps |
| @jridgewell/trace-mapping | 0.3.31 | MIT | https://github.com/jridgewell/sourcemaps |
| @nodable/entities | 3.1.0 | MIT | https://github.com/nodable/val-parsers |
| @nodelib/fs.scandir | 2.1.5 | MIT | https://github.com/nodelib/nodelib/tree/master/packages/fs/fs.scandir |
| @nodelib/fs.stat | 2.0.5 | MIT | https://github.com/nodelib/nodelib/tree/master/packages/fs/fs.stat |
| @nodelib/fs.walk | 1.2.8 | MIT | https://github.com/nodelib/nodelib/tree/master/packages/fs/fs.walk |
| @react-native-community/cli-clean | 21.1.2 | MIT | https://github.com/react-native-community/cli |
| @react-native-community/cli-config-android | 21.1.2 | MIT | https://github.com/react-native-community/cli |
| @react-native-community/cli-config-apple | 21.1.2 | MIT | https://github.com/react-native-community/cli |
| @react-native-community/cli-config | 21.1.2 | MIT | https://github.com/react-native-community/cli |
| @react-native-community/cli-doctor | 21.1.2 | MIT | https://github.com/react-native-community/cli |
| @react-native-community/cli-platform-android | 21.1.2 | MIT | https://github.com/react-native-community/cli |
| @react-native-community/cli-platform-apple | 21.1.2 | MIT | https://github.com/react-native-community/cli |
| @react-native-community/cli-platform-ios | 21.1.2 | MIT | https://github.com/react-native-community/cli |
| @react-native-community/cli-server-api | 21.1.2 | MIT | https://github.com/react-native-community/cli |
| @react-native-community/cli-tools | 21.1.2 | MIT | https://github.com/react-native-community/cli |
| @react-native-community/cli-types | 21.1.2 | MIT | https://github.com/react-native-community/cli |
| @react-native-community/cli | 21.1.2 | MIT | https://github.com/react-native-community/cli |
| @react-native/asset-utils | 0.89.1 | MIT | https://github.com/react/react-native |
| @react-native/babel-plugin-codegen | 0.89.1 | MIT | https://github.com/react/react-native |
| @react-native/babel-preset | 0.89.1 | MIT | https://github.com/react/react-native |
| @react-native/codegen | 0.89.1 | MIT | https://github.com/react/react-native |
| @react-native/community-cli-plugin | 0.89.1 | MIT | https://github.com/react/react-native |
| @react-native/debugger-frontend | 0.89.1 | BSD-3-Clause | https://github.com/react/react-native |
| @react-native/debugger-shell | 0.89.1 | MIT | https://github.com/react/react-native |
| @react-native/dev-middleware | 0.89.1 | MIT | https://github.com/react/react-native |
| @react-native/gradle-plugin | 0.89.1 | MIT | https://github.com/react/react-native |
| @react-native/js-polyfills | 0.89.1 | MIT | https://github.com/react/react-native |
| @react-native/metro-babel-transformer | 0.89.1 | MIT | https://github.com/react/react-native |
| @react-native/metro-config | 0.89.1 | MIT | https://github.com/react/react-native |
| @react-native/normalize-colors | 0.89.1 | MIT | https://github.com/react/react-native |
| @react-native/virtualized-lists | 0.89.1 | MIT | https://github.com/react/react-native |
| @sideway/address | 4.1.5 | BSD-3-Clause | https://github.com/sideway/address |
| @sideway/formula | 3.0.1 | BSD-3-Clause | https://github.com/sideway/formula |
| @sideway/pinpoint | 2.0.0 | BSD-3-Clause | https://github.com/sideway/pinpoint |
| @sinclair/typebox | 0.27.12 | MIT | https://github.com/sinclairzx81/sinclair-typebox |
| @types/babel__core | 7.20.5 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped |
| @types/babel__generator | 7.27.0 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped |
| @types/babel__template | 7.4.4 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped |
| @types/babel__traverse | 7.28.0 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped |
| @types/connect | 3.4.38 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped |
| @types/istanbul-lib-coverage | 2.0.6 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped |
| @types/istanbul-lib-report | 3.0.3 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped |
| @types/istanbul-reports | 3.0.4 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped |
| @types/node | 26.6.5 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped |
| @types/react | 19.3.4 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped |
| @types/source-map | 0.5.2 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped |
| @types/ws | 7.4.7 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped |
| @types/yargs-parser | 21.0.3 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped |
| @types/yargs | 17.0.35 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped |
| @vscode/sudo-prompt | 9.3.2 | MIT | https://github.com/microsoft/vscode-sudo-prompt |
| accepts | 1.3.9 | MIT | https://github.com/jshttp/accepts |
| accepts | 2.0.0 | MIT | https://github.com/jshttp/accepts |
| acorn | 8.19.0 | MIT | https://github.com/acornjs/acorn |
| agent-base | 7.1.4 | MIT | https://github.com/TooTallNate/proxy-agents |
| anser | 1.4.10 | MIT | https://github.com/IonicaBizau/anser |
| ansi-fragments | 0.2.1 | MIT | https://github.com/zamotany/ansi-fragments |
| ansi-regex | 4.1.1 | MIT | https://github.com/chalk/ansi-regex |
| ansi-regex | 5.0.1 | MIT | https://github.com/chalk/ansi-regex |
| ansi-styles | 3.2.1 | MIT | https://github.com/chalk/ansi-styles |
| ansi-styles | 4.3.0 | MIT | https://github.com/chalk/ansi-styles |
| ansi-styles | 5.2.0 | MIT | https://github.com/chalk/ansi-styles |
| anynum | 1.0.1 | MIT | https://github.com/NaturalIntelligence/anynum |
| appdirsjs | 1.2.8 | MIT | https://github.com/codingjerk/appdirsjs |
| argparse | 2.0.1 | Python-2.0 | https://github.com/nodeca/argparse |
| asap | 2.0.6 | MIT | https://github.com/kriskowal/asap |
| astral-regex | 1.0.0 | MIT | https://github.com/kevva/astral-regex |
| async-limiter | 1.0.1 | MIT | https://github.com/strml/async-limiter |
| babel-plugin-polyfill-corejs2 | 0.4.17 | MIT | https://github.com/babel/babel-polyfills |
| babel-plugin-polyfill-corejs3 | 0.13.0 | MIT | https://github.com/babel/babel-polyfills |
| babel-plugin-polyfill-regenerator | 0.6.8 | MIT | https://github.com/babel/babel-polyfills |
| babel-plugin-transform-flow-enums | 0.0.2 | MIT | https://github.com/facebook/flow |
| base64-js | 1.5.1 | MIT | https://github.com/beatgammit/base64-js |
| baseline-browser-mapping | 2.11.32 | Apache-2.0 | https://github.com/web-platform-dx/baseline-browser-mapping |
| bl | 4.1.0 | MIT | https://github.com/rvagg/bl |
| body-parser | 2.4.0 | MIT | https://github.com/expressjs/body-parser |
| boolbase | 1.0.0 | ISC | https://github.com/fb55/boolbase |
| braces | 3.0.3 | MIT | https://github.com/micromatch/braces |
| browserslist | 4.29.4 | MIT | https://github.com/browserslist/browserslist |
| bser | 2.1.2 | MIT | https://github.com/facebook/watchman |
| buffer-from | 1.1.2 | MIT | https://github.com/LinusU/buffer-from |
| buffer | 5.7.1 | MIT | https://github.com/feross/buffer |
| bytes | 3.1.2 | MIT | https://github.com/visionmedia/bytes.js |
| call-bind-apply-helpers | 1.0.2 | MIT | https://github.com/ljharb/call-bind-apply-helpers |
| call-bound | 1.0.4 | MIT | https://github.com/ljharb/call-bound |
| callsites | 3.1.0 | MIT | https://github.com/sindresorhus/callsites |
| camelcase | 5.3.1 | MIT | https://github.com/sindresorhus/camelcase |
| camelcase | 6.3.0 | MIT | https://github.com/sindresorhus/camelcase |
| caniuse-lite | 1.0.30001819 | CC-BY-4.0 | https://github.com/browserslist/caniuse-lite |
| chalk | 4.1.2 | MIT | https://github.com/chalk/chalk |
| ci-info | 3.9.0 | MIT | https://github.com/watson/ci-info |
| cli-cursor | 3.1.0 | MIT | https://github.com/sindresorhus/cli-cursor |
| cli-spinners | 2.9.2 | MIT | https://github.com/sindresorhus/cli-spinners |
| cliui | 6.0.0 | ISC | https://github.com/yargs/cliui |
| cliui | 8.0.1 | ISC | https://github.com/yargs/cliui |
| clone | 1.0.4 | MIT | https://github.com/pvorb/node-clone |
| color-convert | 1.9.3 | MIT | https://github.com/Qix-/color-convert |
| color-convert | 2.0.1 | MIT | https://github.com/Qix-/color-convert |
| color-name | 1.1.3 | MIT | https://github.com/dfcreative/color-name |
| color-name | 1.1.4 | MIT | https://github.com/colorjs/color-name |
| colorette | 1.4.0 | MIT | https://github.com/jorgebucaran/colorette |
| command-exists | 1.2.9 | MIT | https://github.com/mathisonian/command-exists |
| commander | 12.1.0 | MIT | https://github.com/tj/commander.js |
| commander | 2.20.3 | MIT | https://github.com/tj/commander.js |
| commander | 9.5.0 | MIT | https://github.com/tj/commander.js |
| compressible | 2.0.18 | MIT | https://github.com/jshttp/compressible |
| compression | 1.8.2 | MIT | https://github.com/expressjs/compression |
| connect | 3.7.0 | MIT | https://github.com/senchalabs/connect |
| content-type | 2.1.0 | MIT | https://github.com/jshttp/content-type |
| convert-source-map | 2.0.0 | MIT | https://github.com/thlorenz/convert-source-map |
| core-js-compat | 3.51.0 | MIT | https://github.com/zloirock/core-js |
| cosmiconfig | 9.0.2 | MIT | https://github.com/cosmiconfig/cosmiconfig |
| cross-spawn | 7.1.2 | MIT | https://github.com/moxystudio/node-cross-spawn |
| css-select | 5.2.2 | BSD-2-Clause | https://github.com/fb55/css-select |
| css-tree | 1.1.3 | MIT | https://github.com/csstree/csstree |
| css-what | 6.2.2 | BSD-2-Clause | https://github.com/fb55/css-what |
| csstype | 3.2.3 | MIT | https://github.com/frenic/csstype |
| dayjs | 1.11.23 | MIT | https://github.com/iamkun/dayjs |
| debug | 2.6.9 | MIT | https://github.com/visionmedia/debug |
| debug | 4.4.3 | MIT | https://github.com/debug-js/debug |
| decamelize | 1.2.0 | MIT | https://github.com/sindresorhus/decamelize |
| defaults | 1.0.4 | MIT | https://github.com/sindresorhus/node-defaults |
| define-lazy-prop | 2.0.0 | MIT | https://github.com/sindresorhus/define-lazy-prop |
| depd | 2.0.0 | MIT | https://github.com/dougwilson/nodejs-depd |
| destroy | 1.2.0 | MIT | https://github.com/stream-utils/destroy |
| dom-serializer | 2.0.0 | MIT | https://github.com/cheeriojs/dom-serializer |
| domelementtype | 2.3.0 | BSD-2-Clause | https://github.com/fb55/domelementtype |
| domhandler | 5.0.3 | BSD-2-Clause | https://github.com/fb55/domhandler |
| domutils | 3.2.2 | BSD-2-Clause | https://github.com/fb55/domutils |
| dunder-proto | 1.0.1 | MIT | https://github.com/es-shims/dunder-proto |
| ee-first | 1.1.1 | MIT | https://github.com/jonathanong/ee-first |
| electron-to-chromium | 1.5.464 | ISC | https://github.com/Kilian/electron-to-chromium |
| emoji-regex | 8.0.0 | MIT | https://github.com/mathiasbynens/emoji-regex |
| encodeurl | 1.0.2 | MIT | https://github.com/pillarjs/encodeurl |
| encodeurl | 2.0.0 | MIT | https://github.com/pillarjs/encodeurl |
| entities | 4.5.0 | BSD-2-Clause | https://github.com/fb55/entities |
| env-paths | 2.2.1 | MIT | https://github.com/sindresorhus/env-paths |
| envinfo | 7.21.0 | MIT | https://github.com/tabrindle/envinfo |
| error-ex | 1.3.4 | MIT | https://github.com/qix-/node-error-ex |
| error-stack-parser | 2.1.4 | MIT | https://github.com/stacktracejs/error-stack-parser |
| errorhandler | 1.5.2 | MIT | https://github.com/expressjs/errorhandler |
| es-define-property | 1.0.1 | MIT | https://github.com/ljharb/es-define-property |
| es-errors | 1.3.0 | MIT | https://github.com/ljharb/es-errors |
| es-object-atoms | 1.1.2 | MIT | https://github.com/ljharb/es-object-atoms |
| escalade | 3.2.0 | MIT | https://github.com/lukeed/escalade |
| escape-html | 1.0.3 | MIT | https://github.com/component/escape-html |
| etag | 1.8.1 | MIT | https://github.com/jshttp/etag |
| execa | 5.1.1 | MIT | https://github.com/sindresorhus/execa |
| exponential-backoff | 3.1.3 | Apache-2.0 | https://github.com/coveooss/exponential-backoff |
| fast-glob | 3.3.3 | MIT | https://github.com/mrmlnc/fast-glob |
| fast-xml-builder | 1.3.2 | MIT | https://github.com/NaturalIntelligence/fast-xml-builder |
| fast-xml-parser | 5.12.1 | MIT | https://github.com/NaturalIntelligence/fast-xml-parser |
| fastq | 1.20.3 | ISC | https://github.com/mcollina/fastq |
| fb-dotslash | 0.5.8 | (MIT OR Apache-2.0) | https://github.com/facebook/dotslash |
| fb-watchman | 2.0.4 | MIT | https://github.com/facebook/watchman |
| fdir | 6.5.0 | MIT | https://github.com/thecodrr/fdir |
| fill-range | 7.1.1 | MIT | https://github.com/jonschlinkert/fill-range |
| finalhandler | 1.1.2 | MIT | https://github.com/pillarjs/finalhandler |
| find-up | 4.1.0 | MIT | https://github.com/sindresorhus/find-up |
| find-up | 5.0.0 | MIT | https://github.com/sindresorhus/find-up |
| flow-enums-runtime | 0.0.6 | MIT | https://github.com/facebook/flow |
| flow-estree | 0.336.0 | MIT | https://github.com/facebook/flow |
| flow-estree | 0.340.0 | MIT | https://github.com/meta/flow |
| flow-parser | 0.336.0 | MIT | https://github.com/facebook/flow |
| flow-parser | 0.340.0 | MIT | https://github.com/meta/flow |
| fresh | 0.5.2 | MIT | https://github.com/jshttp/fresh |
| fs-extra | 8.1.0 | MIT | https://github.com/jprichardson/node-fs-extra |
| function-bind | 1.1.2 | MIT | https://github.com/Raynos/function-bind |
| gensync | 1.0.0-beta.2 | MIT | https://github.com/loganfsmyth/gensync |
| get-caller-file | 2.0.5 | ISC | https://github.com/stefanpenner/get-caller-file |
| get-intrinsic | 1.3.0 | MIT | https://github.com/ljharb/get-intrinsic |
| get-proto | 1.0.1 | MIT | https://github.com/ljharb/get-proto |
| get-stream | 6.0.1 | MIT | https://github.com/sindresorhus/get-stream |
| glob-parent | 5.1.2 | ISC | https://github.com/gulpjs/glob-parent |
| gopd | 1.2.0 | MIT | https://github.com/ljharb/gopd |
| graceful-fs | 4.2.11 | ISC | https://github.com/isaacs/node-graceful-fs |
| has-flag | 4.0.0 | MIT | https://github.com/sindresorhus/has-flag |
| has-symbols | 1.1.0 | MIT | https://github.com/inspect-js/has-symbols |
| hasown | 2.0.4 | MIT | https://github.com/inspect-js/hasOwn |
| hermes-compiler | 260318099.0.9 | MIT | https://github.com/meta/hermes |
| http-errors | 2.0.1 | MIT | https://github.com/jshttp/http-errors |
| https-proxy-agent | 7.0.6 | MIT | https://github.com/TooTallNate/proxy-agents |
| human-signals | 2.1.0 | Apache-2.0 | https://github.com/ehmicky/human-signals |
| iconv-lite | 0.7.3 | MIT | https://github.com/pillarjs/iconv-lite |
| ieee754 | 1.2.1 | BSD-3-Clause | https://github.com/feross/ieee754 |
| import-fresh | 3.3.1 | MIT | https://github.com/sindresorhus/import-fresh |
| inherits | 2.0.4 | ISC | https://github.com/isaacs/inherits |
| invariant | 2.2.4 | MIT | https://github.com/zertosh/invariant |
| is-arrayish | 0.2.1 | MIT | https://github.com/qix-/node-is-arrayish |
| is-core-module | 2.17.0 | MIT | https://github.com/inspect-js/is-core-module |
| is-docker | 2.2.1 | MIT | https://github.com/sindresorhus/is-docker |
| is-extglob | 2.1.1 | MIT | https://github.com/jonschlinkert/is-extglob |
| is-fullwidth-code-point | 2.0.0 | MIT | https://github.com/sindresorhus/is-fullwidth-code-point |
| is-fullwidth-code-point | 3.0.0 | MIT | https://github.com/sindresorhus/is-fullwidth-code-point |
| is-glob | 4.0.3 | MIT | https://github.com/micromatch/is-glob |
| is-interactive | 1.0.0 | MIT | https://github.com/sindresorhus/is-interactive |
| is-number | 7.0.0 | MIT | https://github.com/jonschlinkert/is-number |
| is-stream | 2.0.1 | MIT | https://github.com/sindresorhus/is-stream |
| is-unicode-supported | 0.1.0 | MIT | https://github.com/sindresorhus/is-unicode-supported |
| is-unsafe | 2.0.3 | MIT | https://github.com/NaturalIntelligence/is-unsafe |
| is-wsl | 1.1.0 | MIT | https://github.com/sindresorhus/is-wsl |
| is-wsl | 2.2.0 | MIT | https://github.com/sindresorhus/is-wsl |
| isexe | 2.0.0 | ISC | https://github.com/isaacs/isexe |
| jest-get-type | 29.6.3 | MIT | https://github.com/jestjs/jest |
| jest-util | 29.7.0 | MIT | https://github.com/jestjs/jest |
| jest-validate | 29.7.0 | MIT | https://github.com/jestjs/jest |
| jest-worker | 29.7.0 | MIT | https://github.com/jestjs/jest |
| joi | 17.13.9 | BSD-3-Clause | https://github.com/hapijs/joi |
| js-tokens | 4.0.0 | MIT | https://github.com/lydell/js-tokens |
| js-yaml | 4.3.3 | MIT | https://github.com/nodeca/js-yaml |
| jsc-safe-url | 0.2.4 | 0BSD | https://github.com/robhogan/jsc-safe-url |
| jsesc | 3.1.0 | MIT | https://github.com/mathiasbynens/jsesc |
| json-parse-even-better-errors | 2.3.1 | MIT | https://github.com/npm/json-parse-even-better-errors |
| json5 | 2.2.3 | MIT | https://github.com/json5/json5 |
| jsonfile | 4.0.0 | MIT | https://github.com/jprichardson/node-jsonfile |
| kleur | 3.0.3 | MIT | https://github.com/lukeed/kleur |
| launch-editor | 2.14.2 | MIT | https://github.com/vitejs/launch-editor |
| leven | 3.1.0 | MIT | https://github.com/sindresorhus/leven |
| lines-and-columns | 1.2.4 | MIT | https://github.com/eventualbuddha/lines-and-columns |
| locate-path | 5.0.0 | MIT | https://github.com/sindresorhus/locate-path |
| locate-path | 6.0.0 | MIT | https://github.com/sindresorhus/locate-path |
| lodash.debounce | 4.0.8 | MIT | https://github.com/lodash/lodash |
| log-symbols | 4.1.0 | MIT | https://github.com/sindresorhus/log-symbols |
| logkitty | 0.7.1 | MIT | https://github.com/zamotany/logkitty |
| loose-envify | 1.4.0 | MIT | https://github.com/zertosh/loose-envify |
| lru-cache | 5.1.1 | ISC | https://github.com/isaacs/node-lru-cache |
| math-intrinsics | 1.1.0 | MIT | https://github.com/es-shims/math-intrinsics |
| mdn-data | 2.0.14 | CC0-1.0 | https://github.com/mdn/data |
| media-typer | 1.1.1 | MIT | https://github.com/jshttp/media-typer |
| memoize-one | 6.0.0 | MIT | https://github.com/alexreardon/memoize-one |
| merge-stream | 2.0.0 | MIT | https://github.com/grncdr/merge-stream |
| merge2 | 1.4.1 | MIT | https://github.com/teambition/merge2 |
| metro-babel-transformer | 0.88.2 | MIT | https://github.com/react/metro |
| metro-cache-key | 0.88.2 | MIT | https://github.com/react/metro |
| metro-cache | 0.88.2 | MIT | https://github.com/react/metro |
| metro-config | 0.88.2 | MIT | https://github.com/react/metro |
| metro-core | 0.88.2 | MIT | https://github.com/react/metro |
| metro-file-map | 0.88.2 | MIT | https://github.com/react/metro |
| metro-minify-terser | 0.88.2 | MIT | https://github.com/react/metro |
| metro-resolver | 0.88.2 | MIT | https://github.com/react/metro |
| metro-runtime | 0.88.2 | MIT | https://github.com/react/metro |
| metro-source-map | 0.88.2 | MIT | https://github.com/react/metro |
| metro-symbolicate | 0.88.2 | MIT | https://github.com/react/metro |
| metro-transform-plugins | 0.88.2 | MIT | https://github.com/react/metro |
| metro-transform-worker | 0.88.2 | MIT | https://github.com/react/metro |
| metro | 0.88.2 | MIT | https://github.com/react/metro |
| micromatch | 4.0.8 | MIT | https://github.com/micromatch/micromatch |
| mime-db | 1.52.0 | MIT | https://github.com/jshttp/mime-db |
| mime-db | 1.54.0 | MIT | https://github.com/jshttp/mime-db |
| mime-types | 2.1.35 | MIT | https://github.com/jshttp/mime-types |
| mime-types | 3.0.2 | MIT | https://github.com/jshttp/mime-types |
| mime | 1.6.0 | MIT | https://github.com/broofa/node-mime |
| mime | 2.6.0 | MIT | https://github.com/broofa/mime |
| mimic-fn | 2.1.0 | MIT | https://github.com/sindresorhus/mimic-fn |
| ms | 2.0.0 | MIT | https://github.com/zeit/ms |
| ms | 2.1.3 | MIT | https://github.com/vercel/ms |
| negotiator | 0.6.5 | MIT | https://github.com/jshttp/negotiator |
| negotiator | 1.1.0 | MIT | https://github.com/jshttp/negotiator |
| nocache | 3.0.4 | MIT | https://github.com/helmetjs/nocache |
| node-int64 | 0.4.0 | MIT | https://github.com/broofa/node-int64 |
| node-releases | 2.0.60 | MIT | https://github.com/chicoxyzzy/node-releases |
| node-stream-zip | 1.17.0 | MIT | https://github.com/antelle/node-stream-zip |
| npm-run-path | 4.0.1 | MIT | https://github.com/sindresorhus/npm-run-path |
| nth-check | 2.1.1 | BSD-2-Clause | https://github.com/fb55/nth-check |
| nullthrows | 1.1.1 | MIT | https://github.com/zertosh/nullthrows |
| ob1 | 0.88.2 | MIT | https://github.com/react/metro |
| object-inspect | 1.13.4 | MIT | https://github.com/inspect-js/object-inspect |
| on-finished | 2.3.0 | MIT | https://github.com/jshttp/on-finished |
| on-finished | 2.4.2 | MIT | https://github.com/jshttp/on-finished |
| on-headers | 1.1.0 | MIT | https://github.com/jshttp/on-headers |
| onetime | 5.1.2 | MIT | https://github.com/sindresorhus/onetime |
| open | 6.4.0 | MIT | https://github.com/sindresorhus/open |
| open | 8.4.2 | MIT | https://github.com/sindresorhus/open |
| ora | 5.4.1 | MIT | https://github.com/sindresorhus/ora |
| p-limit | 2.3.0 | MIT | https://github.com/sindresorhus/p-limit |
| p-limit | 3.1.0 | MIT | https://github.com/sindresorhus/p-limit |
| p-locate | 4.1.0 | MIT | https://github.com/sindresorhus/p-locate |
| p-locate | 5.0.0 | MIT | https://github.com/sindresorhus/p-locate |
| p-try | 2.2.0 | MIT | https://github.com/sindresorhus/p-try |
| parent-module | 1.0.1 | MIT | https://github.com/sindresorhus/parent-module |
| parse-json | 5.2.0 | MIT | https://github.com/sindresorhus/parse-json |
| parseurl | 1.3.3 | MIT | https://github.com/pillarjs/parseurl |
| path-exists | 4.0.0 | MIT | https://github.com/sindresorhus/path-exists |
| path-expression-matcher | 1.6.2 | MIT | https://github.com/NaturalIntelligence/path-expression-matcher |
| path-key | 3.1.1 | MIT | https://github.com/sindresorhus/path-key |
| path-parse | 1.0.7 | MIT | https://github.com/jbgutierrez/path-parse |
| picocolors | 1.1.1 | ISC | https://github.com/alexeyraspopov/picocolors |
| pretty-format | 29.7.0 | MIT | https://github.com/jestjs/jest |
| promise | 8.3.0 | MIT | https://github.com/then/promise |
| prompts | 2.4.2 | MIT | https://github.com/terkelg/prompts |
| qs | 6.17.1 | BSD-3-Clause | https://github.com/ljharb/qs |
| queue-microtask | 1.2.3 | MIT | https://github.com/feross/queue-microtask |
| range-parser | 1.2.1 | MIT | https://github.com/jshttp/range-parser |
| raw-body | 3.0.2 | MIT | https://github.com/stream-utils/raw-body |
| react-devtools-core | 8.0.1 | MIT | https://github.com/react/react |
| react-is | 18.3.1 | MIT | https://github.com/facebook/react |
| react-native-safe-area-context | 5.11.1 | MIT | https://github.com/appandflow/react-native-safe-area-context |
| react-native-svg | 15.16.2 | MIT | https://github.com/software-mansion/react-native-svg |
| react-native-url-polyfill | 4.0.0 | MIT | https://github.com/charpeni/react-native-url-polyfill |
| react-native-video | 6.20.0 | MIT | https://github.com/TheWidlarzGroup/react-native-video |
| react-native | 0.89.1 | MIT | https://github.com/react/react-native |
| react-refresh | 0.14.2 | MIT | https://github.com/facebook/react |
| react | 19.3.1 | MIT | https://github.com/react/react |
| readable-stream | 3.6.2 | MIT | https://github.com/nodejs/readable-stream |
| regenerate-unicode-properties | 10.3.0 | MIT | https://github.com/mathiasbynens/regenerate-unicode-properties |
| regenerate | 1.5.0 | MIT | https://github.com/mathiasbynens/regenerate |
| regenerator-runtime | 0.13.11 | MIT | https://github.com/facebook/regenerator/tree/main/packages/runtime |
| regexpu-core | 6.5.5 | MIT | https://github.com/mathiasbynens/regexpu-core |
| regjsgen | 0.8.0 | MIT | https://github.com/bnjmnt4n/regjsgen |
| regjsparser | 1.0.1 | BSD-2-Clause | https://github.com/jviereck/regjsparser |
| require-directory | 2.1.1 | MIT | https://github.com/troygoode/node-require-directory |
| require-main-filename | 2.0.0 | ISC | https://github.com/yargs/require-main-filename |
| resolve-from | 4.0.0 | MIT | https://github.com/sindresorhus/resolve-from |
| resolve | 1.22.13 | MIT | https://github.com/browserify/resolve |
| restore-cursor | 3.1.0 | MIT | https://github.com/sindresorhus/restore-cursor |
| reusify | 1.1.0 | MIT | https://github.com/mcollina/reusify |
| run-parallel | 1.2.0 | MIT | https://github.com/feross/run-parallel |
| safe-buffer | 5.2.1 | MIT | https://github.com/feross/safe-buffer |
| safer-buffer | 2.1.2 | MIT | https://github.com/ChALkeR/safer-buffer |
| scheduler | 0.28.0 | MIT | https://github.com/react/react |
| semver | 6.3.2 | ISC | https://github.com/npm/node-semver |
| semver | 7.8.6 | ISC | https://github.com/npm/node-semver |
| send | 0.19.2 | MIT | https://github.com/pillarjs/send |
| serialize-error | 2.1.0 | MIT | https://github.com/sindresorhus/serialize-error |
| serve-static | 1.16.3 | MIT | https://github.com/expressjs/serve-static |
| set-blocking | 2.0.0 | ISC | https://github.com/yargs/set-blocking |
| setprototypeof | 1.2.0 | ISC | https://github.com/wesleytodd/setprototypeof |
| shebang-command | 2.0.0 | MIT | https://github.com/kevva/shebang-command |
| shebang-regex | 3.0.0 | MIT | https://github.com/sindresorhus/shebang-regex |
| shell-quote | 1.12.0 | MIT | https://github.com/ljharb/shell-quote |
| side-channel-list | 1.0.1 | MIT | https://github.com/ljharb/side-channel-list |
| side-channel-map | 1.0.1 | MIT | https://github.com/ljharb/side-channel-map |
| side-channel-weakmap | 1.0.2 | MIT | https://github.com/ljharb/side-channel-weakmap |
| side-channel | 1.1.1 | MIT | https://github.com/ljharb/side-channel |
| signal-exit | 3.0.7 | ISC | https://github.com/tapjs/signal-exit |
| sisteransi | 1.0.5 | MIT | https://github.com/terkelg/sisteransi |
| slice-ansi | 2.1.0 | MIT | https://github.com/chalk/slice-ansi |
| source-map-support | 0.5.21 | MIT | https://github.com/evanw/node-source-map-support |
| source-map | 0.5.7 | BSD-3-Clause | https://github.com/mozilla/source-map |
| source-map | 0.6.1 | BSD-3-Clause | https://github.com/mozilla/source-map |
| stackframe | 1.3.4 | MIT | https://github.com/stacktracejs/stackframe |
| stacktrace-parser | 0.1.11 | MIT | https://github.com/errwischt/stacktrace-parser |
| statuses | 1.5.0 | MIT | https://github.com/jshttp/statuses |
| statuses | 2.0.2 | MIT | https://github.com/jshttp/statuses |
| string-width | 4.2.3 | MIT | https://github.com/sindresorhus/string-width |
| string_decoder | 1.3.0 | MIT | https://github.com/nodejs/string_decoder |
| strip-ansi | 5.2.0 | MIT | https://github.com/chalk/strip-ansi |
| strip-ansi | 6.0.1 | MIT | https://github.com/chalk/strip-ansi |
| strip-final-newline | 2.0.0 | MIT | https://github.com/sindresorhus/strip-final-newline |
| strnum | 2.5.1 | MIT | https://github.com/NaturalIntelligence/strnum |
| supports-color | 7.2.0 | MIT | https://github.com/chalk/supports-color |
| supports-color | 8.1.1 | MIT | https://github.com/chalk/supports-color |
| supports-preserve-symlinks-flag | 1.0.0 | MIT | https://github.com/inspect-js/node-supports-preserve-symlinks-flag |
| terser | 5.51.4 | BSD-2-Clause | https://github.com/terser/terser |
| throat | 5.0.0 | MIT | https://github.com/ForbesLindesay/throat |
| tinyglobby | 0.2.17 | MIT | https://github.com/SuperchupuDev/tinyglobby |
| to-regex-range | 5.0.1 | MIT | https://github.com/micromatch/to-regex-range |
| toidentifier | 1.0.1 | MIT | https://github.com/component/toidentifier |
| type-fest | 0.7.1 | (MIT OR CC0-1.0) | https://github.com/sindresorhus/type-fest |
| type-is | 2.1.0 | MIT | https://github.com/jshttp/type-is |
| typescript | 6.0.3 | Apache-2.0 | https://github.com/microsoft/TypeScript |
| undici-types | 8.9.0 | MIT | https://github.com/nodejs/undici |
| unicode-canonical-property-names-ecmascript | 2.0.1 | MIT | https://github.com/mathiasbynens/unicode-canonical-property-names-ecmascript |
| unicode-match-property-ecmascript | 2.0.0 | MIT | https://github.com/mathiasbynens/unicode-match-property-ecmascript |
| unicode-match-property-value-ecmascript | 2.2.1 | MIT | https://github.com/mathiasbynens/unicode-match-property-value-ecmascript |
| unicode-property-aliases-ecmascript | 2.2.0 | MIT | https://github.com/mathiasbynens/unicode-property-aliases-ecmascript |
| universalify | 0.1.2 | MIT | https://github.com/RyanZim/universalify |
| unpipe | 1.0.0 | MIT | https://github.com/stream-utils/unpipe |
| update-browserslist-db | 1.3.4 | MIT | https://github.com/browserslist/update-db |
| util-deprecate | 1.0.2 | MIT | https://github.com/TooTallNate/util-deprecate |
| utils-merge | 1.0.1 | MIT | https://github.com/jaredhanson/utils-merge |
| vary | 1.1.2 | MIT | https://github.com/jshttp/vary |
| vlq | 1.0.1 | MIT | https://github.com/Rich-Harris/vlq |
| wcwidth | 1.0.1 | MIT | https://github.com/timoxley/wcwidth |
| whatwg-fetch | 3.6.20 | MIT | https://github.com/github/fetch |
| which-module | 2.0.1 | ISC | https://github.com/nexdrew/which-module |
| which | 2.0.2 | ISC | https://github.com/isaacs/node-which |
| wrap-ansi | 6.2.0 | MIT | https://github.com/chalk/wrap-ansi |
| wrap-ansi | 7.0.0 | MIT | https://github.com/chalk/wrap-ansi |
| ws | 6.2.7 | MIT | https://github.com/websockets/ws |
| ws | 7.5.14 | MIT | https://github.com/websockets/ws |
| ws | 7.5.16 | MIT | https://github.com/websockets/ws |
| xml-naming | 0.3.1 | MIT | https://github.com/NaturalIntelligence/xml-naming |
| y18n | 4.0.3 | ISC | https://github.com/yargs/y18n |
| y18n | 5.0.8 | ISC | https://github.com/yargs/y18n |
| yallist | 3.1.1 | ISC | https://github.com/isaacs/yallist |
| yaml | 2.9.1 | ISC | https://github.com/eemeli/yaml |
| yargs-parser | 18.1.3 | ISC | https://github.com/yargs/yargs-parser |
| yargs-parser | 21.1.1 | ISC | https://github.com/yargs/yargs-parser |
| yargs | 15.4.1 | MIT | https://github.com/yargs/yargs |
| yargs | 17.7.3 | MIT | https://github.com/yargs/yargs |
| yocto-queue | 0.1.0 | MIT | https://github.com/sindresorhus/yocto-queue |
| zod | 4.6.7 | MIT | https://github.com/colinhacks/zod |
| zustand | 5.1.0 | MIT | https://github.com/pmndrs/zustand |

<!-- mobile-npm:end -->

## iOS dependencies

Versions come from `ios/Podfile.lock`; license declarations come from the
corresponding React Native 0.89.1 podspecs and upstream license files.
React Native's React, RCT, FBLazyVector, ReactCommon and generated bridge pods
are components of the same MIT-licensed React Native distribution.

| Component | Version | License | Source |
| --- | --- | --- | --- |
| React Native and its React/RCT bridge pods | 0.89.1 | MIT | https://github.com/facebook/react-native |
| ReactNativeDependencies | 0.89.1 | MIT wrapper; component licenses below | https://github.com/facebook/react-native |
| Boost | 1.84.0 | BSL-1.0 | https://www.boost.org/LICENSE_1_0.txt |
| DoubleConversion | 1.1.6 | BSD-3-Clause | https://github.com/google/double-conversion/blob/v1.1.6/LICENSE |
| fast_float | 8.0.0 | MIT | https://github.com/fastfloat/fast_float |
| fmt | 12.1.0 | MIT | https://github.com/fmtlib/fmt |
| glog | 0.3.5 | BSD-3-Clause | https://github.com/google/glog |
| Hermes | 260318099.0.9 | MIT | https://github.com/facebook/hermes |
| RCT-Folly | 2024.11.18.00 | Apache-2.0 | https://github.com/facebook/folly |
| SocketRocket | 0.7.1 | BSD-3-Clause | https://github.com/facebookincubator/SocketRocket |
| Yoga | 0.0.0 pod version, React Native 0.89.1 source | MIT | https://github.com/facebook/yoga |
| react-native-safe-area-context | 5.11.1 | MIT | https://github.com/appandflow/react-native-safe-area-context |
| react-native-video | 6.20.0 | MIT | https://github.com/TheWidlarzGroup/react-native-video |

## Android runtime dependencies

The React Native Gradle plugin maps the app declarations to
`com.facebook.react:react-android:0.89.1` and
`com.facebook.hermes:hermes-android:260318099.0.9`. The app also declares
`com.facebook.fresco:animated-gif:3.9.0`, React Native's Fresco version, so GIFs
animate. `react-native-video` 6.20.0 brings media3 1.8.0 for video playback, with
its DASH, HLS and SmoothStreaming modules turned off in `android/build.gradle`.
Hermes is enabled; the optional JSC branch is not part of this inventory.

The table records 126 resolved runtime library components, including transitive
dependencies. They are what Gradle 9.9.4 resolves for the app's
`releaseRuntimeClasspath`, with the app's Kotlin 2.3.21 declaration. The
coroutines and Kotlin BOMs are dependency metadata, so they are omitted from the
code attribution table. License names and links come from the resolved upstream POMs;
`javax.inject:1` has no POM license declaration, so its Apache-2.0 attribution was
verified in the published source JAR.
This metadata inventory does not claim a built or signed release artifact.

<!-- mobile-android:start -->

| Maven library | Resolved version | Upstream license |
| --- | --- | --- |
| androidx.activity:activity-ktx | 1.10.1 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.activity:activity | 1.10.1 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.annotation:annotation-experimental | 1.4.0 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.annotation:annotation-jvm | 1.9.1 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.annotation:annotation | 1.9.1 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.appcompat:appcompat-resources | 1.7.0 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.appcompat:appcompat | 1.7.0 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.arch.core:core-common | 2.2.0 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.arch.core:core-runtime | 2.2.0 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.autofill:autofill | 1.3.0 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.biometric:biometric | 1.4.0 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.collection:collection-jvm | 1.4.4 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.collection:collection | 1.4.4 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.concurrent:concurrent-futures | 1.1.0 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.core:core-ktx | 1.13.1 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.core:core-viewtree | 1.0.0 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.core:core | 1.13.1 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.cursoradapter:cursoradapter | 1.0.0 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.customview:customview-poolingcontainer | 1.0.0 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.customview:customview | 1.0.0 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.drawerlayout:drawerlayout | 1.0.0 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.emoji2:emoji2-views-helper | 1.3.0 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.emoji2:emoji2 | 1.3.0 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.exifinterface:exifinterface | 1.3.6 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.fragment:fragment | 1.6.2 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.interpolator:interpolator | 1.0.0 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.lifecycle:lifecycle-common-java8 | 2.8.7 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.lifecycle:lifecycle-common-jvm | 2.8.7 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.lifecycle:lifecycle-common | 2.8.7 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.lifecycle:lifecycle-livedata-core-ktx | 2.8.7 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.lifecycle:lifecycle-livedata-core | 2.8.7 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.lifecycle:lifecycle-livedata | 2.8.7 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.lifecycle:lifecycle-process | 2.8.7 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.lifecycle:lifecycle-runtime-android | 2.8.7 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.lifecycle:lifecycle-runtime-ktx-android | 2.8.7 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.lifecycle:lifecycle-runtime-ktx | 2.8.7 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.lifecycle:lifecycle-runtime | 2.8.7 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.lifecycle:lifecycle-viewmodel-android | 2.8.7 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.lifecycle:lifecycle-viewmodel-ktx | 2.8.7 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.lifecycle:lifecycle-viewmodel-savedstate | 2.8.7 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.lifecycle:lifecycle-viewmodel | 2.8.7 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.loader:loader | 1.0.0 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.media3:media3-common | 1.8.0 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.media3:media3-container | 1.8.0 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.media3:media3-database | 1.8.0 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.media3:media3-datasource-okhttp | 1.8.0 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.media3:media3-datasource | 1.8.0 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.media3:media3-decoder | 1.8.0 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.media3:media3-exoplayer | 1.8.0 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.media3:media3-extractor | 1.8.0 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.media3:media3-session | 1.8.0 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.media3:media3-ui | 1.8.0 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.media:media | 1.7.0 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.profileinstaller:profileinstaller | 1.4.0 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.recyclerview:recyclerview | 1.3.0 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.resourceinspection:resourceinspection-annotation | 1.0.1 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.savedstate:savedstate-ktx | 1.2.1 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.savedstate:savedstate | 1.2.1 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.startup:startup-runtime | 1.1.1 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.swiperefreshlayout:swiperefreshlayout | 1.1.0 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.tracing:tracing | 1.1.0 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.vectordrawable:vectordrawable-animated | 1.1.0 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.vectordrawable:vectordrawable | 1.1.0 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.versionedparcelable:versionedparcelable | 1.1.1 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.viewpager:viewpager | 1.0.0 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.window:window-core-android | 1.5.1 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.window:window-core | 1.5.1 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| androidx.window:window | 1.5.1 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| com.facebook.fbjni:fbjni | 0.8.1 | [APACHE-2](https://github.com/facebookincubator/fbjni/blob/main/LICENSE) |
| com.facebook.fresco:animated-base | 3.9.0 | [MIT](https://github.com/facebook/fresco/blob/main/LICENSE) |
| com.facebook.fresco:animated-drawable | 3.9.0 | [MIT](https://github.com/facebook/fresco/blob/main/LICENSE) |
| com.facebook.fresco:animated-gif-lite | 3.9.0 | [MIT](https://github.com/facebook/fresco/blob/main/LICENSE) |
| com.facebook.fresco:animated-gif | 3.9.0 | [MIT](https://github.com/facebook/fresco/blob/main/LICENSE) |
| com.facebook.fresco:drawee | 3.9.0 | [MIT](https://github.com/facebook/fresco/blob/main/LICENSE) |
| com.facebook.fresco:fbcore | 3.9.0 | [MIT](https://github.com/facebook/fresco/blob/main/LICENSE) |
| com.facebook.fresco:fresco | 3.9.0 | [MIT](https://github.com/facebook/fresco/blob/main/LICENSE) |
| com.facebook.fresco:imagepipeline-base | 3.9.0 | [MIT](https://github.com/facebook/fresco/blob/main/LICENSE) |
| com.facebook.fresco:imagepipeline-native | 3.9.0 | [MIT](https://github.com/facebook/fresco/blob/main/LICENSE) |
| com.facebook.fresco:imagepipeline-okhttp3 | 3.9.0 | [MIT](https://github.com/facebook/fresco/blob/main/LICENSE) |
| com.facebook.fresco:imagepipeline | 3.9.0 | [MIT](https://github.com/facebook/fresco/blob/main/LICENSE) |
| com.facebook.fresco:memory-type-ashmem | 3.9.0 | [MIT](https://github.com/facebook/fresco/blob/main/LICENSE) |
| com.facebook.fresco:memory-type-java | 3.9.0 | [MIT](https://github.com/facebook/fresco/blob/main/LICENSE) |
| com.facebook.fresco:memory-type-native | 3.9.0 | [MIT](https://github.com/facebook/fresco/blob/main/LICENSE) |
| com.facebook.fresco:middleware | 3.9.0 | [MIT](https://github.com/facebook/fresco/blob/main/LICENSE) |
| com.facebook.fresco:nativeimagefilters | 3.9.0 | [MIT](https://github.com/facebook/fresco/blob/main/LICENSE) |
| com.facebook.fresco:nativeimagetranscoder | 3.9.0 | [MIT](https://github.com/facebook/fresco/blob/main/LICENSE) |
| com.facebook.fresco:soloader | 3.9.0 | [MIT](https://github.com/facebook/fresco/blob/main/LICENSE) |
| com.facebook.fresco:ui-common | 3.9.0 | [MIT](https://github.com/facebook/fresco/blob/main/LICENSE) |
| com.facebook.fresco:ui-core | 3.9.0 | [MIT](https://github.com/facebook/fresco/blob/main/LICENSE) |
| com.facebook.fresco:urimod | 3.9.0 | [MIT](https://github.com/facebook/fresco/blob/main/LICENSE) |
| com.facebook.fresco:vito-core-common-impl | 3.9.0 | [MIT](https://github.com/facebook/fresco/blob/main/LICENSE) |
| com.facebook.fresco:vito-core-impl | 3.9.0 | [MIT](https://github.com/facebook/fresco/blob/main/LICENSE) |
| com.facebook.fresco:vito-core-java-impl | 3.9.0 | [MIT](https://github.com/facebook/fresco/blob/main/LICENSE) |
| com.facebook.fresco:vito-core | 3.9.0 | [MIT](https://github.com/facebook/fresco/blob/main/LICENSE) |
| com.facebook.fresco:vito-drawee-support | 3.9.0 | [MIT](https://github.com/facebook/fresco/blob/main/LICENSE) |
| com.facebook.fresco:vito-options | 3.9.0 | [MIT](https://github.com/facebook/fresco/blob/main/LICENSE) |
| com.facebook.fresco:vito-provider | 3.9.0 | [MIT](https://github.com/facebook/fresco/blob/main/LICENSE) |
| com.facebook.fresco:vito-renderer | 3.9.0 | [MIT](https://github.com/facebook/fresco/blob/main/LICENSE) |
| com.facebook.fresco:vito-source | 3.9.0 | [MIT](https://github.com/facebook/fresco/blob/main/LICENSE) |
| com.facebook.hermes:hermes-android | 260318099.0.9 | [MIT License](https://github.com/facebook/hermes/blob/HEAD/LICENSE) |
| com.facebook.infer.annotation:infer-annotation | 0.18.0 | [MIT license](https://github.com/facebook/infer/blob/master/LICENSE) |
| com.facebook.react:react-android | 0.89.1 | [MIT License](https://github.com/facebook/react-native/blob/HEAD/LICENSE) |
| com.facebook.soloader:annotation | 0.12.1 | [Apache-2](https://github.com/facebook/soloader/blob/main/LICENSE) |
| com.facebook.soloader:nativeloader | 0.12.1 | [Apache-2](https://github.com/facebook/soloader/blob/main/LICENSE) |
| com.facebook.soloader:soloader | 0.12.1 | [Apache-2](https://github.com/facebook/soloader/blob/main/LICENSE) |
| com.facebook.yoga:proguard-annotations | 1.19.0 | [MIT License](https://github.com/facebook/yoga/blob/master/LICENSE) |
| com.google.code.findbugs:jsr305 | 3.0.2 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| com.google.guava:failureaccess | 1.0.3 | [Apache License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| com.google.guava:guava | 33.8.0-android | [Apache License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| com.google.guava:listenablefuture | 9999.0-empty-to-avoid-conflict-with-guava | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| com.parse.bolts:bolts-tasks | 1.4.0 | [BSD License](https://github.com/BoltsFramework/Bolts-Android/blob/master/LICENSE) |
| com.squareup.okhttp3:okhttp-urlconnection | 4.9.2 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| com.squareup.okhttp3:okhttp | 4.12.0 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| com.squareup.okio:okio-jvm | 3.6.0 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| com.squareup.okio:okio | 3.6.0 | [The Apache Software License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| javax.inject:javax.inject | 1 | [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0) |
| org.jetbrains.kotlin:kotlin-annotations-jvm | 1.3.72 | [The Apache License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| org.jetbrains.kotlin:kotlin-stdlib-common | 2.3.21 | [Apache-2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| org.jetbrains.kotlin:kotlin-stdlib-jdk7 | 1.9.10 | [The Apache License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| org.jetbrains.kotlin:kotlin-stdlib-jdk8 | 1.9.10 | [The Apache License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| org.jetbrains.kotlin:kotlin-stdlib | 2.3.21 | [Apache-2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
| org.jetbrains.kotlinx:kotlinx-coroutines-android | 1.8.1 | [The Apache Software License, Version 2.0](https://www.apache.org/licenses/LICENSE-2.0.txt) |
| org.jetbrains.kotlinx:kotlinx-coroutines-core-jvm | 1.8.1 | [The Apache Software License, Version 2.0](https://www.apache.org/licenses/LICENSE-2.0.txt) |
| org.jetbrains.kotlinx:kotlinx-coroutines-core | 1.8.1 | [The Apache Software License, Version 2.0](https://www.apache.org/licenses/LICENSE-2.0.txt) |
| org.jetbrains:annotations | 23.0.0 | [The Apache Software License, Version 2.0](https://www.apache.org/licenses/LICENSE-2.0.txt) |
| org.jspecify:jspecify | 1.0.1 | [The Apache License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) |
<!-- mobile-android:end -->

React Native's Android native sources also incorporate the following components,
whose versions are pinned by its native dependency catalog. Their licenses apply
in addition to the Maven wrapper's license.

| Native component | Android catalog version | License | Source |
| --- | --- | --- | --- |
| Boost | 1.83.0 | BSL-1.0 | https://www.boost.org/LICENSE_1_0.txt |
| DoubleConversion | 1.1.6 | BSD-3-Clause | https://github.com/google/double-conversion/blob/v1.1.6/LICENSE |
| fast_float | 8.0.0 | MIT | https://github.com/fastfloat/fast_float |
| fmt | 12.1.0 | MIT | https://github.com/fmtlib/fmt |
| Folly | 2024.11.18.00 | Apache-2.0 | https://github.com/facebook/folly |
| glog | 0.3.5 | BSD-3-Clause | https://github.com/google/glog |
| gflags | 2.2.0 | BSD-3-Clause | https://github.com/gflags/gflags |
| nlohmann/json | 3.12.0 | MIT | https://github.com/nlohmann/json |
| Yoga | React Native 0.89.1 source | MIT | https://github.com/facebook/yoga |


## Vendored native cryptography

`native/ConcordCrypto/Vendor/argon2/` includes the portable Argon2 reference
implementation and its BLAKE2 support, obtained from the `argon2@0.41.1` npm
tarball. It is dual-licensed under CC0-1.0 or Apache-2.0. The complete upstream
license is preserved at `native/ConcordCrypto/Vendor/argon2/LICENSE`, and source
hashes and provenance are recorded in the adjacent `Vendor/README.md`.
Apple CryptoKit and Security.framework are platform APIs, not vendored libraries.

## Vendored development tooling

`vendor/deepmerge/` contains the MIT-licensed deepmerge 4.3.1 CommonJS build
(including its bundled is-mergeable-object implementation), with a local fix for
returned-object prototype poisoning. Copyright (c) 2012 James Halliday, Josh Duff,
and other contributors. The complete license is retained in
`vendor/deepmerge/LICENSE`; source hashes, the exact patch and removal criteria
are documented in `vendor/deepmerge/README.md`.

`vendor/picomatch-2/` and `vendor/picomatch-4/` contain the MIT-licensed picomatch
2.3.2 and 4.0.7, with the upstream fix for CVE-2026-138148 and a local linear-time
rewrite of `removeBackslashes`. Copyright (c) 2017-present, Jon Schlinkert. Each
directory retains the complete license.
`vendor/picomatch-2/README.md` documents the sources, the patch and the removal
criteria for both.

This repository uses `ste-writing` to edit technical documentation. The skill adapts the [cure for AI slop writing kit](https://github.com/woosal1337/blog/tree/b912d5fa59f368253683af2ebfac64ad6d08312d/videos/ep01-the-cure-for-ai-slop). Copyright (c) 2026 Ege Çelebi, MIT License.

## Bundled fonts

| Font | File | License | Copyright / Source |
| --- | --- | --- | --- |
| Droidiga | `Droidiga.otf` | Commercial freeware (designer grant) | Copyright (c) 2013 Frank Hemmekam — https://www.fontspace.com/droidiga-font-f29933 |
| Source Sans Pro | `SourceSans.otf` | SIL OFL 1.1 (RFN "Source") | Copyright (c) 2010, 2012 Adobe Systems Incorporated — https://github.com/adobe-fonts/source-sans-pro |

Full license texts and evidence records are preserved in `assets/fonts/LICENSES.md`.
