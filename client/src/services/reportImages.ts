import { callBackend } from "./backend.js";

export async function uploadReportPhoto(file: File): Promise<string> {
  const image = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Unable to read this photo."));
    reader.readAsDataURL(file);
  });
  const result = await callBackend<{ image: string }, { imageUrl: string }>("uploadReportImage", { image });
  return result.imageUrl;
}
