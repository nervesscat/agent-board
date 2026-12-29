/**
 * The smaller copies of a picture the board serves (`/api/uploads/12?size=small`), by the longest side in
 * pixels: `small` for thumbnails (288 px on the page, twice that on a dense screen), `screen` for a picture
 * shown fitted to the window. A picture that is not larger, or a type that cannot be made smaller, is sent as
 * it is under the same address.
 */
export const PICTURE_SIDES = { small: 640, screen: 1600 } as const
export type PictureSize = keyof typeof PICTURE_SIDES
export const isPictureSize = (value: unknown): value is PictureSize =>
  typeof value === 'string' && Object.hasOwn(PICTURE_SIDES, value)
