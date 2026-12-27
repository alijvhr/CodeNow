// Contract: the update APK's own FileProvider; a subclass, as the app template already declares androidx's FileProvider.
package io.github.alijvhr.codenow.update

import androidx.core.content.FileProvider

class UpdateFileProvider : FileProvider()
