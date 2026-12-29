package expo.modules.t3selfupdate

import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import android.util.Base64
import androidx.core.content.FileProvider
import com.google.crypto.tink.subtle.Ed25519Verify
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.nio.charset.StandardCharsets
import java.security.GeneralSecurityException
import java.security.MessageDigest
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

class T3SelfUpdateModule : Module() {
  private val executor = Executors.newSingleThreadExecutor()
  private val checksumExecutor = Executors.newSingleThreadExecutor()
  private val downloadInProgress = AtomicBoolean(false)
  private val cancelRequested = AtomicBoolean(false)
  private val activeConnection = AtomicReference<HttpURLConnection?>(null)

  private class SelfUpdateException(
    val code: String,
    override val message: String,
    cause: Throwable? = null
  ) : Exception(message, cause)

  override fun definition() = ModuleDefinition {
    Name("T3SelfUpdate")

    Events("onDownloadProgress")

    AsyncFunction("getInstalledVersion") { promise: Promise ->
      val context = appContext.reactContext ?: appContext.currentActivity
      if (context == null) {
        promise.reject("ERR_NO_CONTEXT", "Android application context is unavailable.", null)
        return@AsyncFunction
      }
      try {
        val info = getPackageInfo(context)
        val versionCode = readLongVersionCode(info)
        if (versionCode <= 0L || versionCode > Int.MAX_VALUE.toLong()) {
          promise.reject("ERR_VERSION_UNKNOWN", "Installed app versionCode is out of supported range.", null)
          return@AsyncFunction
        }
        val versionName = info.versionName ?: "0.0.0"
        promise.resolve(
          mapOf(
            "versionName" to versionName,
            "versionCode" to versionCode.toInt()
          )
        )
      } catch (error: Exception) {
        promise.reject("ERR_VERSION_READ", error.message ?: "Unable to read installed version.", error)
      }
    }

    AsyncFunction("cleanupStaleApks") { installedVersionCode: Int, promise: Promise ->
      val context = appContext.reactContext ?: appContext.currentActivity
      if (context == null) {
        promise.reject("ERR_NO_CONTEXT", "Android application context is unavailable.", null)
        return@AsyncFunction
      }
      executor.execute {
        try {
          val deleted = deleteStaleFiles(updatesDir(context), installedVersionCode)
          promise.resolve(deleted)
        } catch (error: Exception) {
          promise.reject("ERR_CLEANUP", error.message ?: "Unable to clean cached APKs.", error)
        }
      }
    }

    AsyncFunction("fetchExpectedSha256") { sha256Url: String, promise: Promise ->
      if (!isPinnedReleaseDownloadUrl(sha256Url)) {
        promise.reject(
          "ERR_UNTRUSTED_URL",
          "Checksum URL is not a pinned HTTPS GitHub release download URL.",
          null
        )
        return@AsyncFunction
      }
      checksumExecutor.execute {
        var connection: HttpURLConnection? = null
        try {
          val deadlineMs = SystemClock.elapsedRealtime() + CHECKSUM_DEADLINE_MS
          connection = openTrustedConnection(
            initialUrl = sha256Url,
            acceptHeader = "text/plain",
            deadlineMs = deadlineMs,
            trackForCancel = false
          )
          val contentLength = connection.contentLengthLong
          if (contentLength > MAX_CHECKSUM_BYTES.toLong()) {
            throw SelfUpdateException("ERR_FILE_TOO_LARGE", "Checksum file exceeds maximum allowed size.")
          }

          val output = ByteArrayOutputStream()
          val buffer = ByteArray(4096)
          var totalRead = 0
          BufferedInputStream(connection.inputStream, 4096).use { input ->
            while (true) {
              ensureNotTimedOut(deadlineMs)
              val read = input.read(buffer)
              if (read < 0) break
              if (read == 0) continue
              totalRead += read
              if (totalRead > MAX_CHECKSUM_BYTES) {
                throw SelfUpdateException("ERR_FILE_TOO_LARGE", "Checksum file exceeds maximum allowed size.")
              }
              output.write(buffer, 0, read)
            }
          }

          val text = output.toString(StandardCharsets.UTF_8.name())
          val hash = parseSha256Sum(text, APK_ASSET_NAME)
            ?: throw SelfUpdateException(
              "ERR_INVALID_CHECKSUM",
              "Checksum file is missing a valid SHA-256 entry for $APK_ASSET_NAME."
            )
          promise.resolve(hash)
        } catch (error: SelfUpdateException) {
          promise.reject(error.code, error.message, error.cause)
        } catch (error: Exception) {
          promise.reject("ERR_DOWNLOAD_FAILED", error.message ?: "Failed to fetch SHA-256 checksum.", error)
        } finally {
          connection?.disconnect()
        }
      }
    }

    AsyncFunction("fetchExpectedSignature") { sigUrl: String, promise: Promise ->
      if (!isPinnedReleaseDownloadUrl(sigUrl)) {
        promise.reject(
          "ERR_UNTRUSTED_URL",
          "Signature URL is not a pinned HTTPS GitHub release download URL.",
          null
        )
        return@AsyncFunction
      }
      checksumExecutor.execute {
        var connection: HttpURLConnection? = null
        try {
          val deadlineMs = SystemClock.elapsedRealtime() + CHECKSUM_DEADLINE_MS
          connection = openTrustedConnection(
            initialUrl = sigUrl,
            acceptHeader = "text/plain",
            deadlineMs = deadlineMs,
            trackForCancel = false
          )
          val contentLength = connection.contentLengthLong
          if (contentLength > MAX_SIGNATURE_BYTES.toLong()) {
            throw SelfUpdateException("ERR_FILE_TOO_LARGE", "Signature file exceeds maximum allowed size.")
          }

          val output = ByteArrayOutputStream()
          val buffer = ByteArray(1024)
          var totalRead = 0
          BufferedInputStream(connection.inputStream, 1024).use { input ->
            while (true) {
              ensureNotTimedOut(deadlineMs)
              val read = input.read(buffer)
              if (read < 0) break
              if (read == 0) continue
              totalRead += read
              if (totalRead > MAX_SIGNATURE_BYTES) {
                throw SelfUpdateException("ERR_FILE_TOO_LARGE", "Signature file exceeds maximum allowed size.")
              }
              output.write(buffer, 0, read)
            }
          }

          val trimmed = output.toString(StandardCharsets.UTF_8.name()).trim()
          val decoded = decodeEd25519Signature(trimmed)
          if (decoded.size != ED25519_SIGNATURE_BYTES) {
            throw SelfUpdateException("ERR_SIGNATURE_INVALID", "Detached Ed25519 signature must decode to 64 bytes.")
          }
          promise.resolve(trimmed)
        } catch (error: SelfUpdateException) {
          promise.reject(error.code, error.message, error.cause)
        } catch (error: Exception) {
          promise.reject("ERR_SIGNATURE_FETCH_FAILED", error.message ?: "Failed to fetch APK signature.", error)
        } finally {
          connection?.disconnect()
        }
      }
    }

    Function("cancelDownload") {
      cancelRequested.set(true)
      activeConnection.getAndSet(null)?.disconnect()
      true
    }

    AsyncFunction("downloadAndVerifyApk") {
        apkUrl: String,
        versionCode: Int,
        expectedSha256: String,
        expectedSignatureBase64: String,
        expectedSizeBytes: Double,
        promise: Promise ->
      val context = appContext.reactContext ?: appContext.currentActivity
      if (context == null) {
        promise.reject("ERR_NO_CONTEXT", "Android application context is unavailable.", null)
        return@AsyncFunction
      }
      if (versionCode <= 0) {
        promise.reject("ERR_INVALID_VERSION", "Target versionCode must be a positive integer.", null)
        return@AsyncFunction
      }
      if (!isPinnedReleaseDownloadUrl(apkUrl)) {
        promise.reject(
          "ERR_UNTRUSTED_URL",
          "Download URL is not a pinned HTTPS GitHub release download URL.",
          null
        )
        return@AsyncFunction
      }
      val normalizedExpected = expectedSha256.trim().lowercase(Locale.ROOT)
      if (!SHA256_REGEX.matches(normalizedExpected)) {
        promise.reject("ERR_INVALID_CHECKSUM", "Expected SHA-256 checksum must be 64 hex characters.", null)
        return@AsyncFunction
      }
      val signatureBytes = try {
        decodeEd25519Signature(expectedSignatureBase64.trim())
      } catch (error: SelfUpdateException) {
        promise.reject(error.code, error.message, null)
        return@AsyncFunction
      }
      val expectedSize =
        if (expectedSizeBytes.isFinite() && expectedSizeBytes > 0.0) expectedSizeBytes.toLong() else -1L
      if (expectedSize > HARD_MAX_APK_BYTES) {
        promise.reject("ERR_FILE_TOO_LARGE", "Release APK exceeds maximum allowed size.", null)
        return@AsyncFunction
      }
      if (!downloadInProgress.compareAndSet(false, true)) {
        promise.reject("ERR_DOWNLOAD_BUSY", "Another update download is already in progress.", null)
        return@AsyncFunction
      }

      cancelRequested.set(false)
      executor.execute {
        var partFile: File? = null
        var targetFile: File? = null
        var touchedTarget = false
        var connection: HttpURLConnection? = null
        try {
          val dir = updatesDir(context)
          val installedVersionCode = readLongVersionCode(getPackageInfo(context))
          if (installedVersionCode <= 0L || installedVersionCode > Int.MAX_VALUE.toLong()) {
            throw SelfUpdateException("ERR_VERSION_UNKNOWN", "Installed app version could not be determined.")
          }
          if (versionCode.toLong() <= installedVersionCode) {
            throw SelfUpdateException(
              "ERR_DOWNGRADE_BLOCKED",
              "Target versionCode must be greater than the installed versionCode."
            )
          }

          deleteStaleFiles(dir, maxOf(installedVersionCode.toInt(), versionCode - 1))

          val maxAllowedBytes = computeMaxAllowedBytes(expectedSize)
          if (dir.usableSpace < computeRequiredSpaceBytes(expectedSize)) {
            throw SelfUpdateException(
              "ERR_INSUFFICIENT_SPACE",
              "Insufficient storage space to download and install this update."
            )
          }

          val overallDeadlineMs = SystemClock.elapsedRealtime() + DOWNLOAD_MAX_DURATION_MS
          var lastProgressMs = SystemClock.elapsedRealtime()
          ensureNotCancelled()
          ensureNotStalled(lastProgressMs, overallDeadlineMs)

          connection = openTrustedConnection(
            initialUrl = apkUrl,
            acceptHeader = "application/octet-stream",
            deadlineMs = overallDeadlineMs,
            trackForCancel = true
          )

          val contentLength = connection.contentLengthLong
          if (contentLength > maxAllowedBytes) {
            throw SelfUpdateException("ERR_FILE_TOO_LARGE", "Update APK exceeds maximum allowed size.")
          }
          if (contentLength > 0L && dir.usableSpace < computeRequiredSpaceBytes(contentLength)) {
            throw SelfUpdateException(
              "ERR_INSUFFICIENT_SPACE",
              "Insufficient storage space to download and install this update."
            )
          }

          val resolvedTarget = File(dir, "T3-Infinity-$versionCode.apk")
          ensureInsideDir(dir, resolvedTarget)
          targetFile = resolvedTarget

          val uniquePart = File.createTempFile("T3-Infinity-$versionCode-", ".part", dir)
          ensureInsideDir(dir, uniquePart)
          partFile = uniquePart

          var bytesWritten = 0L
          var lastEmitMs = 0L
          val buffer = ByteArray(BUFFER_SIZE)

          BufferedInputStream(connection.inputStream, BUFFER_SIZE).use { input ->
            FileOutputStream(uniquePart).use { output ->
              while (true) {
                ensureNotCancelled()
                ensureNotStalled(lastProgressMs, overallDeadlineMs)
                val read = input.read(buffer)
                if (read < 0) break
                if (read == 0) continue
                lastProgressMs = SystemClock.elapsedRealtime()
                bytesWritten += read
                if (bytesWritten > maxAllowedBytes) {
                  throw SelfUpdateException("ERR_FILE_TOO_LARGE", "Downloaded APK exceeds maximum allowed size.")
                }
                output.write(buffer, 0, read)

                val nowMs = SystemClock.elapsedRealtime()
                if (nowMs - lastEmitMs >= PROGRESS_INTERVAL_MS) {
                  lastEmitMs = nowMs
                  emitProgress(versionCode, bytesWritten, contentLength)
                }
              }
              output.flush()
              output.fd.sync()
            }
          }

          ensureNotCancelled()
          emitProgress(versionCode, bytesWritten, if (contentLength > 0L) contentLength else bytesWritten)

          if (uniquePart.length() != bytesWritten) {
            throw SelfUpdateException("ERR_DOWNLOAD_FAILED", "Downloaded APK size mismatch on disk.")
          }

          // Hash the closed saved file on disk before moving or installing.
          val actualBytes = sha256File(uniquePart, overallDeadlineMs)
          val expectedBytes = hexToBytes(normalizedExpected)
          if (!MessageDigest.isEqual(actualBytes, expectedBytes)) {
            val actualHex = bytesToHex(actualBytes)
            uniquePart.delete()
            throw SelfUpdateException(
              "ERR_CHECKSUM_MISMATCH",
              "SHA-256 checksum mismatch for downloaded APK (expected ${normalizedExpected.take(12)}…, got ${actualHex.take(12)}…)."
            )
          }

          // Verify detached Ed25519 signature over the 32-byte raw SHA-256 digest of the APK.
          // Android 10-12 (API 29-32) lack JCA Ed25519, so we use Google Tink Ed25519Verify.
          verifyEd25519Signature(signatureBytes, actualBytes)

          // Verify APK package name, exact versionCode, and no downgrade before moving.
          verifyApkArchive(
            context = context,
            apkFile = uniquePart,
            expectedVersionCode = versionCode.toLong(),
            installedVersionCode = installedVersionCode
          )

          touchedTarget = true
          if (resolvedTarget.exists() && !resolvedTarget.delete()) {
            throw SelfUpdateException("ERR_DOWNLOAD_FAILED", "Unable to replace previous cached APK.")
          }
          if (!uniquePart.renameTo(resolvedTarget)) {
            uniquePart.copyTo(resolvedTarget, overwrite = true)
            uniquePart.delete()
          }

          promise.resolve(
            mapOf(
              "path" to resolvedTarget.canonicalPath,
              "sha256" to bytesToHex(actualBytes),
              "bytesWritten" to bytesWritten.toDouble(),
              "versionCode" to versionCode
            )
          )
        } catch (error: SelfUpdateException) {
          partFile?.delete()
          if (touchedTarget) {
            targetFile?.delete()
          }
          promise.reject(error.code, error.message, error.cause)
        } catch (error: Exception) {
          partFile?.delete()
          if (touchedTarget) {
            targetFile?.delete()
          }
          val code = if (cancelRequested.get()) "ERR_DOWNLOAD_CANCELLED" else "ERR_DOWNLOAD_FAILED"
          val message =
            if (cancelRequested.get()) "Update download was cancelled."
            else error.message ?: "Failed to download APK update."
          promise.reject(code, message, if (cancelRequested.get()) null else error)
        } finally {
          if (connection != null) {
            activeConnection.compareAndSet(connection, null)
            connection.disconnect()
          }
          downloadInProgress.set(false)
        }
      }
    }

    Function("canRequestPackageInstalls") {
      val context = appContext.reactContext ?: appContext.currentActivity ?: return@Function false
      canInstallUnknownApps(context)
    }

    Function("openUnknownAppSourcesSettings") {
      val context = appContext.currentActivity ?: appContext.reactContext ?: return@Function false
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return@Function true
      return@Function try {
        val intent = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES).apply {
          data = Uri.parse("package:${context.packageName}")
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(intent)
        true
      } catch (_: Exception) {
        false
      }
    }

    AsyncFunction("installApk") { apkPath: String, expectedVersionCode: Int, promise: Promise ->
      val context = appContext.currentActivity ?: appContext.reactContext
      if (context == null) {
        promise.reject("ERR_NO_CONTEXT", "Android application context is unavailable.", null)
        return@AsyncFunction
      }
      if (expectedVersionCode <= 0) {
        promise.reject("ERR_INVALID_VERSION", "Expected versionCode must be a positive integer.", null)
        return@AsyncFunction
      }
      if (!canInstallUnknownApps(context)) {
        promise.resolve(false)
        return@AsyncFunction
      }
      try {
        val dir = updatesDir(context)
        val apkFile = File(apkPath).canonicalFile
        ensureInsideDir(dir, apkFile)
        if (!apkFile.isFile) {
          promise.reject("ERR_FILE_MISSING", "Verified APK file was not found in updates cache.", null)
          return@AsyncFunction
        }

        val installedVersionCode = readLongVersionCode(getPackageInfo(context))
        try {
          verifyApkArchive(
            context = context,
            apkFile = apkFile,
            expectedVersionCode = expectedVersionCode.toLong(),
            installedVersionCode = installedVersionCode
          )
        } catch (error: SelfUpdateException) {
          apkFile.delete()
          promise.reject(error.code, error.message, error.cause)
          return@AsyncFunction
        }

        val authority = "${context.packageName}.t3selfupdate.fileprovider"
        val contentUri = FileProvider.getUriForFile(context, authority, apkFile)
        val installIntent = Intent(Intent.ACTION_VIEW).apply {
          setDataAndType(contentUri, APK_MIME_TYPE)
          addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(installIntent)
        promise.resolve(true)
      } catch (error: Exception) {
        promise.reject("ERR_INSTALL_FAILED", error.message ?: "Unable to launch Android installer.", error)
      }
    }

    OnDestroy {
      cancelRequested.set(true)
      activeConnection.getAndSet(null)?.disconnect()
      executor.shutdownNow()
      checksumExecutor.shutdownNow()
    }
  }

  private fun emitProgress(versionCode: Int, bytesWritten: Long, totalBytes: Long) {
    val percent = if (totalBytes > 0) {
      ((bytesWritten.toDouble() / totalBytes.toDouble()) * 100.0).toInt().coerceIn(0, 100)
    } else {
      null
    }
    sendEvent(
      "onDownloadProgress",
      mapOf(
        "versionCode" to versionCode,
        "bytesWritten" to bytesWritten.toDouble(),
        "totalBytes" to totalBytes.toDouble(),
        "percent" to percent
      )
    )
  }

  private fun ensureNotCancelled() {
    if (cancelRequested.get()) {
      throw SelfUpdateException("ERR_DOWNLOAD_CANCELLED", "Update download was cancelled.")
    }
  }

  private fun ensureNotTimedOut(deadlineMs: Long) {
    if (SystemClock.elapsedRealtime() > deadlineMs) {
      throw SelfUpdateException("ERR_DOWNLOAD_TIMEOUT", "Update download timed out.")
    }
  }

  private fun ensureNotStalled(lastProgressMs: Long, overallDeadlineMs: Long) {
    val nowMs = SystemClock.elapsedRealtime()
    if (nowMs - lastProgressMs > DOWNLOAD_STALL_TIMEOUT_MS || nowMs > overallDeadlineMs) {
      throw SelfUpdateException("ERR_DOWNLOAD_TIMEOUT", "Update download timed out.")
    }
  }

  private fun computeMaxAllowedBytes(expectedSizeBytes: Long): Long {
    if (expectedSizeBytes <= 0L) return HARD_MAX_APK_BYTES
    val withPercent = (expectedSizeBytes * 1.1).toLong()
    val withHeadroom = expectedSizeBytes + EXTRA_SIZE_HEADROOM_BYTES
    return minOf(HARD_MAX_APK_BYTES, maxOf(withPercent, withHeadroom))
  }

  private fun computeRequiredSpaceBytes(sizeBytes: Long): Long {
    if (sizeBytes <= 0L) return HARD_MAX_APK_BYTES + MIN_INSTALL_MARGIN_BYTES
    val multiple = (sizeBytes * 2.5).toLong()
    val withMargin = sizeBytes + MIN_INSTALL_MARGIN_BYTES
    return maxOf(multiple, withMargin)
  }

  private fun sha256File(file: File, deadlineMs: Long): ByteArray {
    val digest = MessageDigest.getInstance("SHA-256")
    val buffer = ByteArray(BUFFER_SIZE)
    BufferedInputStream(FileInputStream(file), BUFFER_SIZE).use { input ->
      while (true) {
        ensureNotCancelled()
        ensureNotTimedOut(deadlineMs)
        val read = input.read(buffer)
        if (read < 0) break
        if (read == 0) continue
        digest.update(buffer, 0, read)
      }
    }
    return digest.digest()
  }

  private fun decodeEd25519Signature(base64Text: String): ByteArray {
    if (base64Text.isBlank()) {
      throw SelfUpdateException("ERR_SIGNATURE_MISSING", "Detached Ed25519 signature is missing.")
    }
    val decoded = try {
      Base64.decode(base64Text, Base64.DEFAULT)
    } catch (_: IllegalArgumentException) {
      throw SelfUpdateException("ERR_SIGNATURE_INVALID", "Detached Ed25519 signature is malformed Base64.")
    }
    if (decoded.size != ED25519_SIGNATURE_BYTES) {
      throw SelfUpdateException("ERR_SIGNATURE_INVALID", "Detached Ed25519 signature must be 64 bytes.")
    }
    return decoded
  }

  private fun verifyEd25519Signature(signatureBytes: ByteArray, sha256DigestBytes: ByteArray) {
    val publicKeyHex = PINNED_UPDATE_ED25519_PUBLIC_KEY_HEX.trim().lowercase(Locale.ROOT)
    if (
      !SHA256_REGEX.matches(publicKeyHex) ||
      publicKeyHex == UNCONFIGURED_ED25519_PUBLIC_KEY_HEX
    ) {
      throw SelfUpdateException(
        "ERR_SIGNATURE_KEY_UNCONFIGURED",
        "Update signing public key is not configured in this build."
      )
    }
    try {
      val verifier = Ed25519Verify(hexToBytes(publicKeyHex))
      verifier.verify(signatureBytes, sha256DigestBytes)
    } catch (error: GeneralSecurityException) {
      throw SelfUpdateException(
        "ERR_SIGNATURE_INVALID",
        "Detached Ed25519 signature verification failed.",
        error
      )
    }
  }

  private fun verifyApkArchive(
    context: Context,
    apkFile: File,
    expectedVersionCode: Long,
    installedVersionCode: Long
  ) {
    if (installedVersionCode <= 0L || installedVersionCode > Int.MAX_VALUE.toLong()) {
      throw SelfUpdateException("ERR_VERSION_UNKNOWN", "Installed app version could not be determined.")
    }
    val archiveInfo = getPackageArchiveInfo(context, apkFile.canonicalPath)
      ?: throw SelfUpdateException("ERR_INVALID_APK", "Downloaded file is not a valid Android APK package.")
    if (archiveInfo.packageName != context.packageName) {
      throw SelfUpdateException(
        "ERR_PACKAGE_MISMATCH",
        "Downloaded APK package name does not match ${context.packageName}."
      )
    }
    val archiveVersionCode = readLongVersionCode(archiveInfo)
    if (archiveVersionCode != expectedVersionCode) {
      throw SelfUpdateException(
        "ERR_VERSION_MISMATCH",
        "Downloaded APK versionCode ($archiveVersionCode) does not match expected ($expectedVersionCode)."
      )
    }
    if (archiveVersionCode <= installedVersionCode) {
      throw SelfUpdateException(
        "ERR_DOWNGRADE_BLOCKED",
        "Downloaded APK versionCode ($archiveVersionCode) is not newer than installed ($installedVersionCode)."
      )
    }
  }

  private fun updatesDir(context: Context): File {
    val dir = File(context.cacheDir, UPDATES_SUBDIR).canonicalFile
    if (!dir.exists() && !dir.mkdirs()) {
      throw IOException("Unable to create APK updates cache directory.")
    }
    return dir
  }

  private fun ensureInsideDir(dir: File, file: File) {
    val dirPath = dir.canonicalPath
    val filePath = file.canonicalPath
    if (!filePath.startsWith(dirPath + File.separator)) {
      throw SecurityException("Update file path escapes the private updates cache directory.")
    }
  }

  private fun deleteStaleFiles(dir: File, installedVersionCode: Int): Int {
    val entries = dir.listFiles() ?: return 0
    var deleted = 0
    for (entry in entries) {
      if (!entry.isFile) continue
      val match = CACHED_APK_REGEX.matchEntire(entry.name)
      if (entry.name.endsWith(".part")) {
        if (entry.delete()) deleted++
        continue
      }
      if (match != null) {
        val cachedVersion = match.groupValues[1].toIntOrNull()
        if (cachedVersion == null || cachedVersion <= installedVersionCode) {
          if (entry.delete()) deleted++
        }
      }
    }
    return deleted
  }

  private fun openTrustedConnection(
    initialUrl: String,
    acceptHeader: String,
    deadlineMs: Long,
    trackForCancel: Boolean
  ): HttpURLConnection {
    var currentUrl = initialUrl
    var redirects = 0
    while (redirects <= MAX_REDIRECTS) {
      if (trackForCancel) ensureNotCancelled()
      val remainingMs = (deadlineMs - SystemClock.elapsedRealtime()).toInt()
      if (remainingMs <= 0) {
        throw SelfUpdateException("ERR_DOWNLOAD_TIMEOUT", "Update download timed out.")
      }
      val isAllowed =
        if (redirects == 0) isPinnedReleaseDownloadUrl(currentUrl)
        else isTrustedReleaseUrl(currentUrl)
      if (!isAllowed) {
        throw SelfUpdateException("ERR_UNTRUSTED_URL", "Blocked redirect or download to untrusted host.")
      }
      val connection = (URL(currentUrl).openConnection() as HttpURLConnection).apply {
        instanceFollowRedirects = false
        connectTimeout = minOf(CONNECT_TIMEOUT_MS, remainingMs)
        readTimeout = minOf(READ_TIMEOUT_MS, remainingMs)
        requestMethod = "GET"
        setRequestProperty("Accept", acceptHeader)
        setRequestProperty("User-Agent", "T3-Infinity-Android")
      }
      if (trackForCancel) {
        activeConnection.set(connection)
        if (cancelRequested.get()) {
          activeConnection.compareAndSet(connection, null)
          connection.disconnect()
          throw SelfUpdateException("ERR_DOWNLOAD_CANCELLED", "Update download was cancelled.")
        }
      }
      val code = connection.responseCode
      if (code in 300..399) {
        val location = connection.getHeaderField("Location")
        if (trackForCancel) activeConnection.compareAndSet(connection, null)
        connection.disconnect()
        if (location.isNullOrBlank()) {
          throw IOException("Redirect response missing Location header.")
        }
        val resolved = URI(currentUrl).resolve(location).toString()
        currentUrl = resolved
        redirects++
        continue
      }
      if (code !in 200..299) {
        if (trackForCancel) activeConnection.compareAndSet(connection, null)
        connection.disconnect()
        throw IOException("Download failed with HTTP $code.")
      }
      return connection
    }
    throw IOException("Too many redirects while downloading update.")
  }

  private fun parseSha256Sum(text: String, expectedFileName: String): String? {
    var matchedHash: String? = null
    val lines = text.lineSequence().map { it.trim() }.filter { it.isNotEmpty() }
    for (line in lines) {
      val match = SHA256_SUM_LINE_REGEX.matchEntire(line) ?: return null
      val hash = match.groupValues[1].lowercase(Locale.ROOT)
      val fileName = match.groupValues[3].trim()
      if (fileName != expectedFileName) continue
      if (matchedHash != null && matchedHash != hash) return null
      matchedHash = hash
    }
    return matchedHash
  }

  private fun canInstallUnknownApps(context: Context): Boolean {
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      context.packageManager.canRequestPackageInstalls()
    } else {
      true
    }
  }

  private fun getPackageInfo(context: Context): PackageInfo {
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      context.packageManager.getPackageInfo(
        context.packageName,
        PackageManager.PackageInfoFlags.of(0)
      )
    } else {
      @Suppress("DEPRECATION")
      context.packageManager.getPackageInfo(context.packageName, 0)
    }
  }

  private fun getPackageArchiveInfo(context: Context, apkPath: String): PackageInfo? {
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      context.packageManager.getPackageArchiveInfo(
        apkPath,
        PackageManager.PackageInfoFlags.of(0)
      )
    } else {
      @Suppress("DEPRECATION")
      context.packageManager.getPackageArchiveInfo(apkPath, 0)
    }
  }

  private fun readLongVersionCode(info: PackageInfo): Long {
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      info.longVersionCode
    } else {
      @Suppress("DEPRECATION")
      info.versionCode.toLong()
    }
  }

  private fun isPinnedReleaseDownloadUrl(rawUrl: String): Boolean {
    return try {
      val uri = URI(rawUrl)
      val scheme = uri.scheme?.lowercase(Locale.ROOT) ?: return false
      if (scheme != "https") return false
      if (!uri.userInfo.isNullOrEmpty()) return false
      val port = uri.port
      if (port != -1 && port != 443) return false
      val host = uri.host?.lowercase(Locale.ROOT) ?: return false
      if (host != "github.com") return false
      val path = uri.rawPath ?: return false
      path.startsWith(PINNED_RELEASE_DOWNLOAD_PREFIX)
    } catch (_: Exception) {
      false
    }
  }

  private fun isTrustedReleaseUrl(rawUrl: String): Boolean {
    return try {
      val uri = URI(rawUrl)
      val scheme = uri.scheme?.lowercase(Locale.ROOT) ?: return false
      if (scheme != "https") return false
      if (!uri.userInfo.isNullOrEmpty()) return false
      val port = uri.port
      if (port != -1 && port != 443) return false
      val host = uri.host?.lowercase(Locale.ROOT) ?: return false
      host in TRUSTED_HOSTS
    } catch (_: Exception) {
      false
    }
  }

  private fun hexToBytes(hex: String): ByteArray {
    val result = ByteArray(hex.length / 2)
    for (i in result.indices) {
      result[i] = hex.substring(i * 2, i * 2 + 2).toInt(16).toByte()
    }
    return result
  }

  private fun bytesToHex(bytes: ByteArray): String {
    val chars = CharArray(bytes.size * 2)
    val hexDigits = "0123456789abcdef"
    for (i in bytes.indices) {
      val v = bytes[i].toInt() and 0xFF
      chars[i * 2] = hexDigits[v ushr 4]
      chars[i * 2 + 1] = hexDigits[v and 0x0F]
    }
    return String(chars)
  }

  companion object {
    private const val UPDATES_SUBDIR = "updates"
    private const val APK_ASSET_NAME = "T3-Infinity.apk"
    private const val APK_MIME_TYPE = "application/vnd.android.package-archive"
    private const val PINNED_RELEASE_DOWNLOAD_PREFIX = "/ThomasMcFarlane/t3-infinity/releases/download/"
    // Detached Ed25519 public key (32-byte raw key as 64 lowercase hex chars).
    // Signed payload: raw 32-byte SHA-256 digest of T3-Infinity.apk.
    // Matches secrets.T3INFINITY_ANDROID_UPDATE_ED25519_PRIVATE_KEY_BASE64.
    private const val UNCONFIGURED_ED25519_PUBLIC_KEY_HEX =
      "0000000000000000000000000000000000000000000000000000000000000000"
    private const val PINNED_UPDATE_ED25519_PUBLIC_KEY_HEX =
      "4ff672942b6d73fe400a66e79cbc9b4ca0ee9235942f43c9ddb1afcee46ba416"
    private const val ED25519_SIGNATURE_BYTES = 64
    private const val BUFFER_SIZE = 32 * 1024
    private const val MAX_CHECKSUM_BYTES = 64 * 1024
    private const val MAX_SIGNATURE_BYTES = 4 * 1024
    private const val HARD_MAX_APK_BYTES = 512L * 1024L * 1024L
    private const val EXTRA_SIZE_HEADROOM_BYTES = 16L * 1024L * 1024L
    private const val MIN_INSTALL_MARGIN_BYTES = 350L * 1024L * 1024L
    private const val PROGRESS_INTERVAL_MS = 150L
    private const val CONNECT_TIMEOUT_MS = 15_000
    private const val READ_TIMEOUT_MS = 60_000
    private const val CHECKSUM_DEADLINE_MS = 30_000L
    private const val DOWNLOAD_STALL_TIMEOUT_MS = 90_000L
    private const val DOWNLOAD_MAX_DURATION_MS = 60L * 60L * 1000L
    private const val MAX_REDIRECTS = 5
    private val SHA256_REGEX = Regex("^[0-9a-f]{64}$")
    private val SHA256_SUM_LINE_REGEX = Regex("^([0-9a-fA-F]{64})\\s+([*]?)(.+)$")
    private val CACHED_APK_REGEX = Regex("^T3-Infinity-(\\d+)\\.apk$")
    private val TRUSTED_HOSTS = setOf(
      "github.com",
      "objects.githubusercontent.com",
      "release-assets.githubusercontent.com"
    )
  }
}
