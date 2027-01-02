import type { Row } from "@/lib/batch";
import { supabase } from "@/lib/session";

/** The photos of saved Books: `<user id>/<receipt>.jpg` in a private bucket. Only the owner can reach them. */
const bucket = () => supabase!.storage.from("covers");

const AT_ONCE = 4;
/** A save waits no longer than this for the next photo to arrive. */
const STALLED_MS = 30_000;
export const LINK_SECONDS = 3600;

/** What has arrived since the page was opened: the cover of each receipt. A retake is another cover. */
const arrived = new Map<string, string>();

type GetPhoto = (coverId: string) => Promise<Blob | undefined>;

/**
 * Uploads the photos of these rows and gives the receipts of those that are there. Never throws.
 * A save that is tried again does not send them twice.
 */
export async function uploadPhotos(rows: Row[], getPhoto: GetPhoto): Promise<string[]> {
  const kept: string[] = [];
  const waiting = [...rows];
  let giveUp = () => {};
  const stalled = new Promise<void>((resolve) => (giveUp = resolve));
  let timer = setTimeout(giveUp, STALLED_MS);

  async function work() {
    const { data } = await supabase!.auth.getSession();
    const userId = data.session?.user.id;
    for (let row; userId && (row = waiting.shift()); ) {
      const { receipt, coverId } = row;
      if (arrived.get(receipt) !== coverId) {
        if (!(await upload(`${userId}/${receipt}.jpg`, coverId, getPhoto))) continue;
        arrived.set(receipt, coverId);
      }
      kept.push(receipt);
      clearTimeout(timer);
      timer = setTimeout(giveUp, STALLED_MS);
    }
  }
  const all = Promise.all(Array.from({ length: AT_ONCE }, work)).catch(() => {});
  await Promise.race([all, stalled]);
  clearTimeout(timer);
  waiting.length = 0;
  return [...kept]; // What still arrives now is too late for the save.
}

/** Tries twice. An earlier photo at the same path is replaced. */
async function upload(path: string, coverId: string, getPhoto: GetPhoto): Promise<boolean> {
  try {
    const photo = await getPhoto(coverId);
    if (!photo) return false;
    const send = async () => !(await bucket().upload(path, photo, { upsert: true })).error;
    return (await send()) || (await send());
  } catch {
    return false;
  }
}

/** Links that work for an hour, by path. A photo that is gone has none. Throws when Storage cannot be asked. */
export async function signPhotos(paths: string[]): Promise<Map<string, string>> {
  const { data, error } = await bucket().createSignedUrls(paths, LINK_SECONDS);
  if (error) throw error;
  return new Map(data.flatMap(({ path, signedUrl }) => (path && signedUrl ? [[path, signedUrl] as const] : [])));
}

/** After their Book is deleted. What cannot be deleted stays behind, where nothing shows it. */
export async function removePhotos(paths: string[]): Promise<void> {
  if (paths.length) await bucket().remove(paths).catch(() => {});
}
