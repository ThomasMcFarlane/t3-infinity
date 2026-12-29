package expo.modules.t3selfupdate

import androidx.core.content.FileProvider

/**
 * Scoped FileProvider subclass to avoid manifest merger conflicts with other Expo modules.
 */
class T3SelfUpdateFileProvider : FileProvider()
