import {
  AESEncryptionKey,
  aesDecryptAsync,
  aesEncryptAsync,
  type AESSealedData,
} from "expo-crypto";

// The returned function closes over native AES-GCM objects only, never the original URL.
function opener(key: AESEncryptionKey, data: AESSealedData) {
  return async () => {
    const bytes = await aesDecryptAsync(data, key);
    try {
      return new TextDecoder().decode(bytes);
    } finally {
      bytes.fill(0);
    }
  };
}

export async function sealPairingUrl(url: string) {
  const bytes = new TextEncoder().encode(url);
  try {
    const key = await AESEncryptionKey.generate();
    return opener(key, await aesEncryptAsync(bytes, key));
  } finally {
    bytes.fill(0);
  }
}
