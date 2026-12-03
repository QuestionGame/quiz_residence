/* Photo URLs, shared by the trainer and the admin panel (no other imports, so admin.html can use it too). */

/* Catalog-size copy of a photo: scripts/make_thumbs.mjs makes them for the photos in the repo
   (…/<section>/X.webp → …/<section>/thumb/X.webp); photos uploaded in the admin panel store `thumb`.
   null → there is no smaller copy, use the original. */
export function thumbOf(item) {
  if (item.thumb) return item.thumb;
  const local = /^(\.\/assets\/img\/[^/]+\/)([^/]+\.webp)$/.exec(item.image || '');
  return local ? `${local[1]}thumb/${local[2]}` : null;
}
