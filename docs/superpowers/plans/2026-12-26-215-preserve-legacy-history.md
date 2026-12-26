# Mobile 215 implementation plan

1. The client change removes the legacy upgrade controls in EncryptionKeysScreen and YouTab and removes the dedicated session and API writers. Keep the legacy sign-in flag and existing identity lifecycle.
2. Test the settings entry point and both account types. Use a request recorder to reject any unintentional replacement. Retain tests for password unlock, key derivation policy and explicit recovery.
3. Update the README, architecture and threat model with the supported sign-in path. Check the Mobile account access guide for release-time changes.
4. Verify the contract against Desktop and Self-Hosted release and current source, run focused and full Mobile tests, type checking and lint, and inspect the supported themes. Record device or service checks that could not run.
5. Review the complete change independently before publication. Coordinate the separate recovery-key result change in #216 against the shared screen.
