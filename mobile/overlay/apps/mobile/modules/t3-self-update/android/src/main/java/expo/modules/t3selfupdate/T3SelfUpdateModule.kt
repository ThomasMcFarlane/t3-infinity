package expo.modules.t3selfupdate

import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import androidx.core.content.FileProvider
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.BufferedInputStream
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.security.MessageDigest
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

class T3SelfUpdateModule : Module() {
  private val executor = Executors.newSingleThreadExecutor()
  private val downloadInProgress = AtomicBoolean(false)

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

    AsyncFunction("downloadAndVerifyApk") { apkUrl: String, versionCode: Int, expectedSha256: String, promise: Promise ->
      val context = appContext.reactContext ?: appContext.currentActivity
      if (context == null) {
        promise.reject("ERR_NO_CONTEXT", "Android application context is unavailable.", null)
        return@AsyncFunction
      }
      if (versionCode <= 0) {
        promise.reject("ERR_INVALID_VERSION", "Target versionCode must be a positive integer.", null)
        return@AsyncFunction
      }
      if (!isTrustedReleaseUrl(apkUrl)) {
        promise.reject("ERR_UNTRUSTED_URL", "Download URL is not an allowed HTTPS GitHub release host.", null)
        return@AsyncFunction
      }
      val normalizedExpected = expectedSha256.trim().lowercase(Locale.ROOT)
      if (!SHA256_REGEX.matches(normalizedExpected)) {
        promise.reject("ERR_INVALID_CHECKSUM", "Expected SHA-256 checksum must be 64 hex characters.", null)
        return@AsyncFunction
      }
      if (!downloadInProgress.compareAndSet(false, true)) {
        promise.reject("ERR_DOWNLOAD_BUSY", "Another update download is already in progress.", null)
        return@AsyncFunction
      }

      executor.execute {
        var partFile: File? = null
        try {
          val dir = updatesDir(context)
          val installedVersionCode = readLongVersionCode(getPackageInfo(context)).toInt()
          deleteStaleFiles(dir, maxOf(installedVersionCode, versionCode - 1))

          val targetFile = File(dir, "T3-Infinity-$versionCode.apk")
          partFile = File(dir, "T3-Infinity-$versionCode.apk.part")
          ensureInsideDir(dir, targetFile)
          ensureInsideDir(dir, partFile)
          if (partFile.exists()) partFile.delete()

          val connection = openTrustedConnection(apkUrl)
          try {
            val contentLength = connection.contentLengthLong
            if (contentLength > 0 && dir.usableSpace < contentLength) {
              throw IOException("Insufficient storage space to download update.")
            }

            val digest = MessageDigest.getInstance("SHA-256")
            var bytesWritten = 0L
            var lastEmitMs = 0L
            val buffer = ByteArray(BUFFER_SIZE)

            BufferedInputStream(connection.inputStream, BUFFER_SIZE).use { input ->
              FileOutputStream(partFile).use { output ->
                while (true) {
                  val read = input.read(buffer)
                  if (read < 0) break
                  if (read == 0) continue
                  digest.update(buffer, 0, read)
                  output.write(buffer, 0, read)
                  bytesWritten += read

                  val nowMs = SystemClock.elapsedRealtime()
                  if (nowMs - lastEmitMs >= PROGRESS_INTERVAL_MS) {
                    lastEmitMs = nowMs
                    emitProgress(versionCode, bytesWritten, contentLength)
                  }
                }
                output.flush()
              }
            }

            emitProgress(versionCode, bytesWritten, if (contentLength > 0) contentLength else bytesWritten)

            val actualBytes = digest.digest()
            val expectedBytes = hexToBytes(normalizedExpected)
            if (!MessageDigest.isEqual(actualBytes, expectedBytes)) {
              partFile.delete()
              val actualHex = bytesToHex(actualBytes)
              promise.reject(
                "ERR_CHECKSUM_MISMATCH",
                "SHA-256 checksum mismatch for downloaded APK (expected ${normalizedExpected.take(12)}…, got ${actualHex.take(12)}…).",
                null
              )
              return@execute
            }

            if (targetFile.exists()) targetFile.delete()
            if (!partFile.renameTo(targetFile)) {
              partFile.copyTo(targetFile, overwrite = true)
              partFile.delete()
            }

            promise.resolve(
              mapOf(
                "path" to targetFile.canonicalPath,
                "sha256" to bytesToHex(actualBytes),
                "bytesWritten" to bytesWritten.toDouble(),
                "versionCode" to versionCode
              )
            )
          } finally {
            connection.disconnect()
          }
        } catch (error: Exception) {
          partFile?.delete()
          promise.reject("ERR_DOWNLOAD_FAILED", error.message ?: "Failed to download APK update.", error)
        } finally {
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

    AsyncFunction("installApk") { apkPath: String, promise: Promise ->
      val context = appContext.currentActivity ?: appContext.reactContext
      if (context == null) {
        promise.reject("ERR_NO_CONTEXT", "Android application context is unavailable.", null)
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
      executor.shutdownNow()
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

  private fun openTrustedConnection(initialUrl: String): HttpURLConnection {
    var currentUrl = initialUrl
    var redirects = 0
    while (redirects <= MAX_REDIRECTS) {
      if (!isTrustedReleaseUrl(currentUrl)) {
        throw SecurityException("Blocked redirect or download to untrusted host.")
      }
      val connection = (URL(currentUrl).openConnection() as HttpURLConnection).apply {
        instanceFollowRedirects = false
        connectTimeout = CONNECT_TIMEOUT_MS
        readTimeout = READ_TIMEOUT_MS
        requestMethod = "GET"
        setRequestProperty("Accept", "application/octet-stream")
        setRequestProperty("User-Agent", "T3-Infinity-Android")
      }
      val code = connection.responseCode
      if (code in 300..399) {
        val location = connection.getHeaderField("Location")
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
        connection.disconnect()
        throw IOException("Download failed with HTTP $code.")
      }
      return connection
    }
    throw IOException("Too many redirects while downloading APK.")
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
        android.content.pm.PackageManager.PackageInfoFlags.of(0)
      )
    } else {
      @Suppress("DEPRECATION")
      context.packageManager.getPackageInfo(context.packageName, 0)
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
    private const val APK_MIME_TYPE = "application/vnd.android.package-archive"
    private const val BUFFER_SIZE = 32 * 1024
    private const val PROGRESS_INTERVAL_MS = 150L
    private const val CONNECT_TIMEOUT_MS = 15_000
    private const val READ_TIMEOUT_MS = 60_000
    private const val MAX_REDIRECTS = 5
    private val SHA256_REGEX = Regex("^[0-9a-f]{64}$")
    private val CACHED_APK_REGEX = Regex("^T3-Infinity-(\\d+)\\.apk$")
    private val TRUSTED_HOSTS = setOf(
      "github.com",
      "objects.githubusercontent.com",
      "release-assets.githubusercontent.com"
    )
  }
}
