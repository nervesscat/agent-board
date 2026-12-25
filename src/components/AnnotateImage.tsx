import {
  Circle,
  MessageSquarePlus,
  MousePointer2,
  MoveUpRight,
  Pencil,
  Redo2,
  Square,
  Type,
  Undo2,
} from 'lucide-react'
import {
  type MouseEvent,
  type PointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { useDiscardChanges } from '#/components/DiscardChanges'
import { InfoTip } from '#/components/InfoTip'
import { TrashIcon } from '#/components/TrashIcon'
import { Button } from '#/components/ui/button'
import { Checkbox } from '#/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '#/components/ui/dialog'
import { Input } from '#/components/ui/input'
import { Label } from '#/components/ui/label'
import { Tip } from '#/components/ui/tooltip'
import {
  type Box,
  type History,
  type Layout,
  type Point,
  type ResizePart,
  RESIZE_PARTS,
  carryNotes,
  chromeOf,
  createHistory,
  cursorOf,
  deleteAt,
  edit,
  fillMark,
  handleAt,
  handlePoint,
  hoverTarget,
  insideBox,
  isFillable,
  isTinyDrag,
  layText,
  LINE_HEIGHT,
  linesOf,
  markAt,
  markBounds,
  marqueeIds,
  onGrip,
  partAt,
  pivotOf,
  redo,
  replace,
  resizeFactors,
  resizeHandleAt,
  rotateMark,
  scaleMark,
  strokeOf,
  textSize,
  translateMark,
  turnBetween,
  unionBounds,
  undo,
} from '#/lib/annotationEdit'
import type { Annotation, AnnotationDoc, AnnotationKind } from '#/lib/annotations'
import { ANNOTATION_TEXT_MAX, annotatable, keepAnnotations } from '#/lib/annotations'
import { errorMessage } from '#/lib/api'
import { composing } from '#/lib/composing'
import { cn } from '#/lib/utils'

/**
 * The canvas an image passes through before it is attached: draw on the picture with a pencil, a
 * box, an arrow, an ellipse or text, select marks to move, turn or delete them, write what each mark
 * means beside it, and attach the flattened picture, which carries the drawings and, as data next to
 * it, the notes. Plain Canvas 2D: the repo has no drawing library.
 */
export interface AnnotatedImage {
  /** The picture as it was drawn on, ready to attach. */
  file: File
  /** The shapes and their notes, to store beside it. */
  annotations: AnnotationDoc
}

type Tool = AnnotationKind | 'note' | 'select'

const TOOLS: { tool: Tool; Icon: typeof Pencil }[] = [
  { tool: 'select', Icon: MousePointer2 },
  { tool: 'pen', Icon: Pencil },
  { tool: 'rect', Icon: Square },
  { tool: 'arrow', Icon: MoveUpRight },
  { tool: 'ellipse', Icon: Circle },
  { tool: 'text', Icon: Type },
  { tool: 'note', Icon: MessageSquarePlus },
]

/** A tool on a phone is its icon alone, as large as a fingertip: with the words the toolbar takes four rows. */
const ICON_ON_PHONE =
  "max-sm:size-9 max-sm:px-0 max-sm:has-data-[icon=inline-start]:pl-0 max-sm:[&_svg:not([class*='size-'])]:size-4.5"

const DEFAULT_COLOR = '#e11d48'
const DEFAULT_WIDTH = 4
// The window keeps this much clear above and below it, and the picture's frame its padding and border.
const FIT_MARGIN = 16
const FRAME_CHROME = 18
// The least the picture is shown at, however little room the window leaves it on a very short screen.
const FIT_MIN = 120

/** The rotate handle sits this far above the selection's box, and is this big, in css pixels. */
const HANDLE_GAP = 26
const HANDLE_RADIUS = 7
/** How far a press may be from the rotate tip and still turn the selection, in css pixels. */
const TIP_REACH = HANDLE_RADIUS * 3
/** The resize handles are squares this wide, and a press within this many css pixels of one takes it. */
const HANDLE_SIZE = 8
const HANDLE_REACH = 8
/** The X that deletes the selection sits this far right of the rotate tip, with a radius of this many css pixels. */
const X_OFFSET = 16
const X_RADIUS = 6
const X_REACH = 9

/**
 * What the canvas paints over the picture with the Select tool: the selection's box, handles and tip, the
 * chrome of the mark under the pointer, and the marquee being dragged. With any other tool there is none.
 */
interface Overlay {
  picked: Annotation[]
  /** The mark under the pointer when it is not selected: its box, handles and tip show, with no X. */
  hovered: Annotation | null
  marquee: Box | null
  /** The pointer is near the rotate tip, so the X that deletes the selection is shown beside it. */
  hover: boolean
}

/** How far a point is from another, in picture pixels, and whether it is within `reach` of it. */
const within = (p: Point, q: Point, reach: number) => Math.hypot(p[0] - q[0], p[1] - q[1]) <= reach

/**
 * A pointer gesture on the picture in Select mode. `next` is the picture the gesture would leave,
 * painted as a preview and committed as one history step when the pointer lets go.
 */
interface Gesture {
  mode: 'move' | 'turn' | 'marquee' | 'resize'
  /** The pointer that began the gesture: a second pointer's moves and release do not drive it. */
  pointer: number
  start: Point
  /** The marks the gesture moves or turns. */
  ids: Set<string>
  /** The picture when the gesture began. */
  base: Annotation[]
  /** What a turn turns about: the centre of the selection's box. */
  centre: Point
  /** A marquee added to the selection (Shift held) rather than replacing it. */
  additive: boolean
  /** A press on a mark that was part of several: a click without a drag picks it alone. */
  pick?: string
  /** A resize: the selection's box when the gesture began, and the handle it grabbed. */
  grip?: { box: Box; part: ResizePart }
  next: Annotation[] | null
}

/** Sets the canvas to draw in a mark's colour, turned as the mark is. */
function takeUp(ctx: CanvasRenderingContext2D, a: Annotation) {
  ctx.strokeStyle = a.color
  ctx.fillStyle = a.color
  if (a.rotation) {
    const [cx, cy] = pivotOf(a)
    ctx.translate(cx, cy)
    ctx.rotate(a.rotation)
    ctx.translate(-cx, -cy)
  }
}

const textFont = (a: Annotation) => `600 ${textSize(a)}px ui-sans-serif, system-ui, sans-serif`

function drawMark(ctx: CanvasRenderingContext2D, a: Annotation, k: number) {
  ctx.save()
  takeUp(ctx, a)
  ctx.lineWidth = a.width
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  if (a.kind === 'pen' && a.points?.length) {
    const [[x0, y0], ...rest] = a.points
    if (!rest.length) {
      ctx.beginPath()
      ctx.arc(x0!, y0!, a.width / 2, 0, Math.PI * 2)
      ctx.fill()
    } else {
      ctx.beginPath()
      ctx.moveTo(x0!, y0!)
      for (const [x, y] of rest) ctx.lineTo(x, y)
      ctx.stroke()
    }
  } else if ((a.kind === 'line' || a.kind === 'arrow') && a.from && a.to) {
    const [x1, y1] = a.from
    const [x2, y2] = a.to
    ctx.beginPath()
    ctx.moveTo(x1, y1)
    ctx.lineTo(x2, y2)
    ctx.stroke()
    if (a.kind === 'arrow') {
      const angle = Math.atan2(y2 - y1, x2 - x1)
      const size = Math.max(10 * k, a.width * 4)
      for (const turn of [Math.PI / 7, -Math.PI / 7]) {
        ctx.beginPath()
        ctx.moveTo(x2, y2)
        ctx.lineTo(x2 - size * Math.cos(angle - turn), y2 - size * Math.sin(angle - turn))
        ctx.stroke()
      }
    }
  } else if (a.kind === 'rect' && a.rect) {
    if (a.fill) ctx.fillRect(a.rect.x, a.rect.y, a.rect.w, a.rect.h)
    ctx.strokeRect(a.rect.x, a.rect.y, a.rect.w, a.rect.h)
  } else if (a.kind === 'ellipse' && a.rect) {
    ctx.beginPath()
    ctx.ellipse(
      a.rect.x + a.rect.w / 2,
      a.rect.y + a.rect.h / 2,
      Math.abs(a.rect.w / 2),
      Math.abs(a.rect.h / 2),
      0,
      0,
      Math.PI * 2,
    )
    if (a.fill) ctx.fill()
    ctx.stroke()
  } else if (a.kind === 'text' && a.from) {
    const [x, y] = a.from
    ctx.font = textFont(a)
    ctx.textBaseline = 'top'
    linesOf(a).forEach((line, i) => ctx.fillText(line, x, y + i * textSize(a) * LINE_HEIGHT))
  }
  ctx.restore()
}

/** Where the next letter goes while a text is being written, on screen only. */
function paintCaret(canvas: HTMLCanvasElement, a: Annotation, k: number) {
  const ctx = canvas.getContext('2d')
  if (!ctx || !a.from) return
  ctx.save()
  takeUp(ctx, a)
  ctx.font = textFont(a)
  const [x, y] = a.from
  const lines = linesOf(a)
  const last = lines.at(-1)
  const end = last ? ctx.measureText(last).width + 2 * k : 0
  const top = y + (lines.length - 1) * textSize(a) * LINE_HEIGHT
  ctx.fillRect(Math.min(x + end, canvas.width - 2 * k), top - 2 * k, 2 * k, textSize(a) + 4 * k)
  ctx.restore()
}

/** The number each note is listed under, in the order the notes are listed. */
function paintNoteNumbers(
  ctx: CanvasRenderingContext2D,
  canvas: HTMLCanvasElement,
  items: Annotation[],
  k: number,
) {
  let n = 0
  for (const item of items) {
    if (!item.note?.trim()) continue
    n++
    const box = markBounds(item)
    const r = Math.max(9 * k, item.width * 2.5)
    const x = Math.min(canvas.width - r, Math.max(r, box.x))
    const y = Math.min(canvas.height - r, Math.max(r, box.y))
    ctx.beginPath()
    ctx.arc(x, y, r, 0, Math.PI * 2)
    ctx.fillStyle = item.color
    ctx.fill()
    ctx.fillStyle = '#ffffff'
    ctx.font = `bold ${Math.round(r * 1.2)}px ui-sans-serif, system-ui, sans-serif`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(String(n), x, y + 0.5)
  }
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
}

/** The selection's box, its handles and its tip, and the marquee being dragged, on screen only. */
function paintOverlay(ctx: CanvasRenderingContext2D, bitmap: ImageBitmap, overlay: Overlay, k: number) {
  ctx.save()
  ctx.strokeStyle = '#0ea5e9'
  ctx.fillStyle = '#ffffff'
  ctx.lineWidth = 2 * k
  ctx.setLineDash([8 * k, 5 * k])
  if (overlay.marquee) {
    const m = overlay.marquee
    ctx.strokeRect(m.x, m.y, m.w, m.h)
  }
  // One box's chrome: the dashed outline, the rotate tip on its stem and the eight resize handles.
  const chrome = (box: Box, withX: boolean) => {
    ctx.setLineDash([8 * k, 5 * k])
    ctx.strokeRect(box.x - 6 * k, box.y - 6 * k, box.w + 12 * k, box.h + 12 * k)
    const [hx, hy] = handleAt(box, HANDLE_GAP * k, bitmap)
    ctx.setLineDash([])
    ctx.beginPath()
    ctx.moveTo(box.x + box.w / 2, box.y - 6 * k)
    ctx.lineTo(hx, hy)
    ctx.stroke()
    ctx.beginPath()
    ctx.arc(hx, hy, HANDLE_RADIUS * k, 0, Math.PI * 2)
    ctx.fill()
    ctx.stroke()
    const size = HANDLE_SIZE * k
    for (const part of RESIZE_PARTS) {
      const [px, py] = handlePoint(box, part)
      ctx.fillRect(px - size / 2, py - size / 2, size, size)
      ctx.strokeRect(px - size / 2, py - size / 2, size, size)
    }
    // The X beside the rotate tip, only while the pointer is near the tip.
    if (withX) {
      const [cx, cy] = deleteAt([hx, hy], X_OFFSET * k, bitmap)
      const r = X_RADIUS * k
      ctx.beginPath()
      ctx.arc(cx, cy, r, 0, Math.PI * 2)
      ctx.fill()
      ctx.stroke()
      ctx.beginPath()
      ctx.moveTo(cx - r / 2, cy - r / 2)
      ctx.lineTo(cx + r / 2, cy + r / 2)
      ctx.moveTo(cx + r / 2, cy - r / 2)
      ctx.lineTo(cx - r / 2, cy + r / 2)
      ctx.stroke()
    }
  }
  const group = unionBounds(overlay.picked)
  if (group) chrome(group, overlay.hover)
  if (overlay.hovered) chrome(markBounds(overlay.hovered), false)
  ctx.restore()
}

/**
 * The picture, the marks, the numbered notes and, when an overlay is given, the selection's box with
 * its rotate handle and the marquee being dragged, at the picture's own size. The overlay is on
 * screen only: the attached render is painted without one. What has a size of its own (a number, an
 * arrow's head, the handles) is measured on screen, so `k` comes from the canvas the person sees.
 */
function paint(
  canvas: HTMLCanvasElement,
  bitmap: ImageBitmap,
  items: Annotation[],
  overlay: Overlay | null,
  k: number,
) {
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(bitmap, 0, 0)
  for (const item of items) drawMark(ctx, item, k)
  // The numbers go on top of the selection's handles on screen, so a selected mark's number is never covered.
  if (overlay) paintOverlay(ctx, bitmap, overlay, k)
  paintNoteNumbers(ctx, canvas, items, k)
}

/**
 * What a drawn-on picture is saved as. A photo stays a JPEG: as a PNG it is about ten times the size, on a phone's
 * line and on every page that shows it. Anything else is a PNG, which keeps a screenshot's letters sharp.
 */
function savedAs(file: File): { type: string; extension: string; quality?: number } {
  return /^image\/(jpe?g|hei[cf])$/.test(file.type)
    ? { type: 'image/jpeg', extension: 'jpg', quality: 0.92 }
    : { type: 'image/png', extension: 'png' }
}

/**
 * How many pixels of the picture one pixel of the screen shows: about 3 for a sharp screen's screenshot
 * in the window, 11 for a photo on a phone. The picture is never shown larger than it is.
 */
function pixelsPerPixel(canvas: HTMLCanvasElement | null) {
  const css = canvas?.getBoundingClientRect().width
  return canvas && css ? Math.max(1, canvas.width / css) : 1
}

/**
 * The canvas dialog. `file` is the picture to annotate; closing without attaching calls `onCancel`, and
 * `onAttachOriginal` keeps the file exactly as it was picked. `onAttach` gets the picture the canvas was
 * showing along with the flattened one: the step belongs to that picture, not to whoever is at the
 * front of the queue by the time the encode has finished.
 */
export function AnnotateImage({
  file,
  onAttach,
  onAttachOriginal,
  onCancel,
  finalFocus,
}: {
  file: File | null
  onAttach: (annotated: AnnotatedImage, source: File) => void
  onAttachOriginal: () => void
  onCancel: () => void
  /** What the focus goes back to when the canvas closes: whatever opened it. */
  finalFocus?: RefObject<HTMLElement | null>
}) {
  const { t } = useTranslation()
  const [bitmap, setBitmap] = useState<ImageBitmap | null>(null)
  const [failed, setFailed] = useState(false)
  // The marks and their undo history: `history.present` is the picture as it stands.
  const [history, setHistory] = useState<History<Annotation[]>>(() => createHistory<Annotation[]>([]))
  const items = history.present
  // The picture while a select gesture is under way; the committed one otherwise.
  const [preview, setPreview] = useState<Annotation[] | null>(null)
  const shown = preview ?? items
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [marquee, setMarquee] = useState<[Point, Point] | null>(null)
  const [tool, setTool] = useState<Tool>('pen')
  const [color, setColor] = useState(DEFAULT_COLOR)
  const [width, setWidth] = useState(DEFAULT_WIDTH)
  // Whether new boxes and ellipses are drawn filled (the Fill checkbox), and whether the pointer is near the rotate tip.
  const [fill, setFill] = useState(false)
  const [tipHover, setTipHover] = useState(false)
  // The mark under the Select tool's pointer, whose chrome shows while it is not selected.
  const [hoverId, setHoverId] = useState<string | null>(null)
  // The Text field, before there is a place for it: the next click on the picture puts it there.
  const [text, setText] = useState('')
  // The text being written on the picture itself: where it was begun, and its mark once it has a letter.
  const [writing, setWriting] = useState<{ at: Point; k: number; id: string | null } | null>(null)
  const textField = useRef<HTMLInputElement>(null)
  const noteField = useRef<HTMLInputElement>(null)
  const textTool = useRef<HTMLButtonElement>(null)
  // A press put the typed text on the picture: the click it ends in is not the start of another one.
  const placed = useRef(false)
  const [draft, setDraft] = useState<Annotation | null>(null)
  // The drawing as the last pointer event left it: a move and the release after it may come before a render, so
  // the next event builds on this, never on the `draft` of the render it was handled in.
  const drawing = useRef<Annotation | null>(null)
  const putDraft = (next: Annotation | null) => {
    drawing.current = next
    setDraft(next)
  }
  const [busy, setBusy] = useState(false)
  // Closing on a picture that was drawn on asks first: its marks and its notes go with it. With no picture shown
  // (the marks of the last one stay here until the next comes) there is nothing to ask about.
  const drawnOn = file !== null && items.length > 0 && !busy
  const { cancel, question, asking } = useDiscardChanges(drawnOn, onCancel, {
    why: t('discardChanges.picture'),
  })
  const canvasRef = useRef<HTMLCanvasElement>(null)
  // The picture's frame and the room it has on screen (see the fit effect below).
  const frameRef = useRef<HTMLDivElement>(null)
  const [room, setRoom] = useState<number | null>(null)
  const origin = useRef<Point | null>(null)
  // The pointer whose press began the drawing, so no other pointer draws or commits its box.
  const originPointer = useRef<number | null>(null)
  // The pointers whose button is down on the canvas, whatever the tool: Escape waits for them to lift.
  const held = useRef(new Set<number>())
  const gesture = useRef<Gesture | null>(null)

  // The marks selected that are still on the picture (an undo can take one away).
  const picked = useMemo(() => shown.filter((a) => selected.has(a.id)), [shown, selected])
  // The X and the tip's hover were set by the pointer over the selection they were for: a new selection (Ctrl+A,
  // a pick, a delete) hides them until the pointer moves near its tip again.
  useEffect(() => {
    setTipHover(false)
  }, [selected])
  const selectedItem = picked.length === 1 ? picked[0] : undefined
  const written = writing?.id ? items.find((a) => a.id === writing.id) : undefined
  // The mark under the Select tool's pointer (an undo can take it away).
  const hoveredMark = useMemo(
    () => (hoverId ? shown.find((a) => a.id === hoverId) : undefined),
    [shown, hoverId],
  )
  const canUndo = history.past.length > 0 && !busy
  const canRedo = history.future.length > 0 && !busy

  // The picture is decoded once, at its natural size: the marks and the flattened render are in its pixels.
  const decoded = useRef<ImageBitmap | null>(null)
  useEffect(() => {
    // A picture going or coming ends the drawing press of the old one: its release may never reach the canvas.
    origin.current = null
    originPointer.current = null
    held.current.clear()
    if (!file) return
    let dead = false
    setBitmap(null)
    setFailed(false)
    setHistory(createHistory<Annotation[]>([]))
    setSelected(new Set())
    setPreview(null)
    setMarquee(null)
    drawing.current = null
    setDraft(null)
    setWriting(null)
    gesture.current = null
    createImageBitmap(file).then(
      (made) => {
        if (dead) return made.close()
        decoded.current?.close()
        decoded.current = made
        setBitmap(made)
      },
      () => !dead && setFailed(true),
    )
    return () => {
      dead = true
    }
  }, [file])
  useEffect(() => () => decoded.current?.close(), [])

  const fresh = (kind: AnnotationKind, [x, y]: Point, k: number): Annotation => ({
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    kind,
    color,
    width: strokeOf(kind, width, k),
    ...(kind === 'rect' || kind === 'ellipse'
      ? { rect: { x, y, w: 0, h: 0 } }
      : {
          from: [x, y] as Point,
          ...(kind === 'pen' ? { points: [[x, y] as Point] } : {}),
        }),
    ...(fill && (kind === 'rect' || kind === 'ellipse') ? { fill: true } : {}),
  })

  // A text mark with these words, begun at a point of the picture, laid out to stay whole on it.
  const worded = (a: Annotation, words: string, start: Point): Annotation => {
    const ctx = canvasRef.current?.getContext('2d')
    if (!ctx || !bitmap) return { ...a, text: words }
    ctx.save()
    ctx.font = textFont(a)
    const laid = layText(words, start, textSize(a), bitmap, (line) => ctx.measureText(line).width)
    ctx.restore()
    return { ...a, ...laid, text: words }
  }

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !bitmap) return
    const drawn = draft ? [...shown, draft] : shown
    const box = marquee && {
      x: Math.min(marquee[0][0], marquee[1][0]),
      y: Math.min(marquee[0][1], marquee[1][1]),
      w: Math.abs(marquee[1][0] - marquee[0][0]),
      h: Math.abs(marquee[1][1] - marquee[0][1]),
    }
    // The selection chrome is on screen only with the Select tool: for the selected marks and the hovered one.
    const chrome = chromeOf(tool, picked, hoveredMark)
    paint(
      canvas,
      bitmap,
      drawn,
      tool === 'select'
        ? { picked: chrome.group, hovered: chrome.hovered, marquee: box || null, hover: tipHover }
        : null,
      pixelsPerPixel(canvas),
    )
    if (writing && tool === 'text')
      paintCaret(canvas, written ?? fresh('text', writing.at, writing.k), writing.k)
  }, [bitmap, shown, draft, tool, picked, hoveredMark, marquee, tipHover, room, writing, written])

  // Where a pointer is in the picture.
  const at = (e: MouseEvent<HTMLCanvasElement>): Point => {
    const el = e.currentTarget
    const box = el.getBoundingClientRect()
    return [((e.clientX - box.left) * el.width) / box.width, ((e.clientY - box.top) * el.height) / box.height]
  }

  // The layout the pointer is measured with: css pixels turned into picture pixels by `k`.
  const layoutAt = (k: number): Layout => ({
    gap: HANDLE_GAP * k,
    handleReach: HANDLE_REACH * k,
    tipReach: TIP_REACH * k,
    k,
    picture: bitmap ?? { width: 0, height: 0 },
  })
  // The X beside the rotate tip of a selection's box, in picture pixels.
  const deleteXAt = (box: Box, k: number): Point =>
    deleteAt(handleAt(box, HANDLE_GAP * k, layoutAt(k).picture), X_OFFSET * k, layoutAt(k).picture)
  // Whether a point is near the rotate tip or the X beside it: the X shows then, and a press on it deletes.
  const nearTip = (box: Box | null, point: Point, k: number) =>
    box !== null &&
    (within(point, deleteXAt(box, k), X_REACH * k) ||
      within(point, handleAt(box, HANDLE_GAP * k, bitmap ?? { width: 0, height: 0 }), TIP_REACH * k))

  // The marks a press at `point` works on: the selection, or the hovered mark that is not selected when the press
  // is on that mark's handles or tip and not on the selection's own grips (`adopt`: it becomes the selection).
  const grabbedAt = (point: Point, k: number, shift: boolean) => {
    const hov = hoverId ? items.find((a) => a.id === hoverId) : undefined
    if (hov && !shift && !selected.has(hov.id)) {
      const layout = layoutAt(k)
      const mine = unionBounds(picked)
      // The X that shows beside the selection's tip takes the press before any other mark's grips.
      const onX = tipHover && mine !== null && within(point, deleteXAt(mine, k), X_REACH * k)
      if (!onX && !(mine && onGrip(mine, point, layout)) && onGrip(markBounds(hov), point, layout))
        return { marks: [hov], adopt: true }
    }
    return { marks: picked, adopt: false }
  }

  const startSelect = (e: PointerEvent<HTMLCanvasElement>, point: Point) => {
    const k = pixelsPerPixel(e.currentTarget)
    const hit = markAt(items, point[0], point[1], k)
    // The mark under the pointer shows its handles and tip though it is not selected: a press on one takes it,
    // as a selected one's would, unless the press is on the selection's own grips.
    const grabbed = grabbedAt(point, k, e.shiftKey)
    if (grabbed.adopt) setSelected(new Set(grabbed.marks.map((a) => a.id)))
    const marks = grabbed.marks
    const box = unionBounds(marks)
    // A touch sends no move before its press, so the press itself shows the X when it lands near the tip. The X
    // is tested only while it shows: a mark under its spot is picked by a tap that did not show it.
    const shown = tipHover
    setTipHover(nearTip(box, point, k))
    if (box) {
      // The X beside the rotate tip deletes the selection, as one step.
      if (shown && within(point, deleteXAt(box, k), X_REACH * k)) {
        deleteSelected()
        return
      }
      // A handle on the box's sides or corners resizes it, even where a mark lies under the edge.
      const handle = resizeHandleAt(box, point, HANDLE_REACH * k)
      if (handle) {
        gesture.current = {
          mode: 'resize',
          pointer: e.pointerId,
          start: point,
          ids: new Set(marks.map((a) => a.id)),
          base: items,
          centre: point,
          additive: false,
          grip: { box, part: handle },
          next: null,
        }
        return
      }
    }
    // Shift-click adds one mark to the selection or takes it away, with no drag. It comes before the rotate handle,
    // so a Shift-press on a selected mark in the handle's band removes it rather than turning the selection.
    if (hit && e.shiftKey) {
      setSelected((prev) => {
        const next = new Set(prev)
        if (next.has(hit.id)) next.delete(hit.id)
        else next.add(hit.id)
        return next
      })
      return
    }
    // The rotate handle of the selection sits above its box, in a band that can hold a mark: a mark under the
    // pointer is picked first, and the handle takes a press that lands on no mark or on one of the selected
    // marks (a selected mark's reach can cover the handle).
    if (box && (!hit || marks.some((a) => a.id === hit.id))) {
      const handle = handleAt(box, HANDLE_GAP * k, bitmap ?? { width: 0, height: 0 })
      if (within(point, handle, TIP_REACH * k)) {
        gesture.current = {
          mode: 'turn',
          pointer: e.pointerId,
          start: point,
          ids: new Set(marks.map((a) => a.id)),
          base: items,
          centre: [box.x + box.w / 2, box.y + box.h / 2],
          additive: false,
          next: null,
        }
        return
      }
    }
    // A press on a mark, or on empty picture inside the selection's box, moves the picked marks; a mark outside
    // the picked group is picked alone first.
    if (hit || (box && insideBox(box, point))) {
      const inGroup = !hit || marks.some((a) => a.id === hit.id)
      const group = hit && !inGroup ? [hit] : marks
      if (hit && !inGroup) setSelected(new Set([hit.id]))
      gesture.current = {
        mode: 'move',
        pointer: e.pointerId,
        start: point,
        ids: new Set(group.map((a) => a.id)),
        base: items,
        centre: point,
        additive: false,
        pick: hit?.id,
        next: null,
      }
      return
    }
    gesture.current = {
      mode: 'marquee',
      pointer: e.pointerId,
      start: point,
      ids: new Set(),
      base: items,
      centre: point,
      additive: e.shiftKey,
      next: null,
    }
    setHoverId(null)
    setMarquee([point, point])
  }

  const onPointerDown = (e: PointerEvent<HTMLCanvasElement>) => {
    // Every press is captured, so its release reaches the canvas wherever the pointer is let go.
    e.currentTarget.setPointerCapture(e.pointerId)
    held.current.add(e.pointerId)
    placed.current = false
    // A second pointer during a gesture or a drawing press (a second finger) is ignored: the first owns the picture.
    if (!bitmap || busy || gesture.current || origin.current) return
    const point = at(e)
    if (tool === 'select') return startSelect(e, point)
    if (tool === 'note') {
      const hit = markAt(items, point[0], point[1], pixelsPerPixel(e.currentTarget))
      setSelected(new Set(hit ? [hit.id] : []))
      return
    }
    // Nothing typed yet: the click chooses the place, and what is typed next goes there (`onClick`).
    if (tool === 'text' && !text.trim()) return
    originPointer.current = e.pointerId
    origin.current = point
    const mark = fresh(tool, point, pixelsPerPixel(e.currentTarget))
    putDraft(tool === 'text' ? worded(mark, text, point) : mark)
  }

  const onPointerMove = (e: PointerEvent<HTMLCanvasElement>) => {
    const g = gesture.current
    if (g && e.pointerId !== g.pointer) return
    if (g) {
      const p = at(e)
      const k = pixelsPerPixel(e.currentTarget)
      if (g.mode === 'marquee') {
        setMarquee([g.start, p])
        return
      }
      // A press that has not moved past the click reach is a pick on release: it changes nothing.
      if (isTinyDrag(g.start, p, k)) g.next = null
      else if (g.mode === 'move') {
        const dx = p[0] - g.start[0]
        const dy = p[1] - g.start[1]
        g.next = g.base.map((a) => (g.ids.has(a.id) ? translateMark(a, dx, dy) : a))
      } else if (g.mode === 'resize' && g.grip) {
        // The handle's edge follows the pointer from the box as it was when the gesture began.
        const f = resizeFactors(g.grip.box, g.grip.part, p, k)
        g.next = g.base.map((a) => (g.ids.has(a.id) ? scaleMark(a, f.anchor, f.sx, f.sy) : a))
      } else {
        const angle = turnBetween(g.centre, g.start, p)
        g.next = g.base.map((a) => (g.ids.has(a.id) ? rotateMark(a, g.centre, angle) : a))
      }
      setPreview(g.next)
      return
    }
    // With no gesture and the Select tool, the pointer's position sets the cursor and whether the X shows.
    if (tool === 'select') return hover(e, at(e))
    const draft = drawing.current
    if (!draft || !origin.current || e.pointerId !== originPointer.current) return
    const [x, y] = at(e)
    const [x0, y0] = origin.current
    putDraft(
      draft.kind === 'pen'
        ? { ...draft, points: [...(draft.points ?? []), [x, y]] }
        : draft.kind === 'rect' || draft.kind === 'ellipse'
          ? {
              ...draft,
              rect: { x: Math.min(x0, x), y: Math.min(y0, y), w: Math.abs(x - x0), h: Math.abs(y - y0) },
            }
          : draft.kind === 'line' || draft.kind === 'arrow'
            ? { ...draft, to: [x, y] }
            : draft,
    )
  }

  const hover = (e: PointerEvent<HTMLCanvasElement>, point: Point) => {
    const k = pixelsPerPixel(e.currentTarget)
    const layout = layoutAt(k)
    // The mark under the pointer shows its chrome; its grips set the cursor when they are not the selection's.
    const id = hoverTarget(items, hoverId, point, layout)
    setHoverId(id)
    const mine = unionBounds(picked)
    const onX = mine !== null && within(point, deleteXAt(mine, k), X_REACH * k)
    setTipHover(nearTip(mine, point, k))
    const hov = id ? items.find((a) => a.id === id) : undefined
    const grips =
      hov &&
      !onX &&
      !selected.has(hov.id) &&
      !(mine && onGrip(mine, point, layout)) &&
      onGrip(markBounds(hov), point, layout)
        ? markBounds(hov)
        : null
    // Set on the element, not through state: a move over the canvas does not re-render the dialog.
    e.currentTarget.style.cursor = onX
      ? 'grab'
      : grips
        ? cursorOf(partAt(grips, items, point, layout, new Set([hov!.id])))
        : cursorOf(partAt(mine, items, point, layout, selected))
  }

  const onPointerLeave = (e: PointerEvent<HTMLCanvasElement>) => {
    if (gesture.current) return
    e.currentTarget.style.cursor = ''
    setHoverId(null)
    // A touch leaves the picture as it lifts, after the press that showed the X: the X stays until the next press.
    if (e.pointerType !== 'touch') setTipHover(false)
  }

  // The drawing press ends on the release of the pointer that began it, whatever gesture another pointer has.
  const finishDraw = (pointer: number, k: number) => {
    const draft = drawing.current
    if (!draft || pointer !== originPointer.current) return
    const box = draft.rect
    const line =
      draft.from && draft.to ? Math.hypot(draft.to[0] - draft.from[0], draft.to[1] - draft.from[1]) : 0
    const tiny = box
      ? box.w < 3 * k && box.h < 3 * k
      : draft.kind === 'pen'
        ? (draft.points?.length ?? 0) < 2
        : (draft.kind === 'line' || draft.kind === 'arrow') && line < 3 * k
    if (!tiny) {
      setHistory((h) => edit(h, [...h.present, draft]))
      setSelected(new Set([draft.id]))
    }
    if (draft.kind === 'text') {
      // The words are on the picture: the field is free for the next ones.
      setText('')
      placed.current = true
    }
    putDraft(null)
    origin.current = null
    originPointer.current = null
  }

  const onPointerUp = (e: PointerEvent<HTMLCanvasElement>) => {
    held.current.delete(e.pointerId)
    const k = pixelsPerPixel(e.currentTarget)
    const g = gesture.current
    if (g && e.pointerId !== g.pointer) {
      finishDraw(e.pointerId, k)
      return
    }
    if (g) {
      gesture.current = null
      if (g.mode === 'marquee') {
        setMarquee(null)
        const end = at(e)
        if (isTinyDrag(g.start, end, k)) {
          // A click on empty picture: it clears the selection, unless Shift was held.
          if (!g.additive) setSelected(new Set())
          return
        }
        const hits = marqueeIds(items, g.start, end, k)
        setSelected((prev) => (g.additive ? new Set([...prev, ...hits]) : new Set(hits)))
        return
      }
      setPreview(null)
      if (g.next && g.next.some((a, i) => a !== g.base[i])) {
        const next = g.next
        setHistory((h) => edit(h, next))
      } else if (g.pick) {
        setSelected(new Set([g.pick]))
      }
      return
    }
    finishDraw(e.pointerId, k)
  }

  // A click, not the press before it: the press takes the focus from a field, and a phone opens its keyboard only
  // for a click. With the Text tool it begins a text where it lands, or takes up the one there; with the Note tool
  // the mark it picked is waiting for its note.
  const onClick = (e: MouseEvent<HTMLCanvasElement>) => {
    if (!bitmap || busy) return
    if (tool === 'note') {
      if (selectedItem) noteField.current?.focus()
      return
    }
    if (tool !== 'text') return
    if (placed.current) {
      placed.current = false
      return
    }
    const point = at(e)
    const hit = items.filter((a) => a.kind === 'text' && insideBox(markBounds(a), point)).at(-1)
    setWriting({ at: hit?.from ?? point, k: pixelsPerPixel(e.currentTarget), id: hit?.id ?? null })
    setSelected(new Set(hit ? [hit.id] : []))
    textField.current?.focus()
  }

  // What is typed goes on the picture as it is typed. The whole text is one step to undo, as its mark is.
  const write = (value: string) => {
    const words = value.slice(0, ANNOTATION_TEXT_MAX)
    if (!writing) return setText(words)
    if (written) {
      setHistory((h) =>
        replace(
          h,
          // The mark goes with its last letter: an empty one would be there and not be seen.
          words.trim()
            ? h.present.map((a) => (a.id === written.id ? worded(a, words, writing.at) : a))
            : h.present.filter((a) => a.id !== written.id),
        ),
      )
      if (!words.trim()) setWriting({ ...writing, id: null })
    } else if (words.trim()) {
      const mark = worded(fresh('text', writing.at, writing.k), words, writing.at)
      setHistory((h) => edit(h, [...h.present, mark]))
      setSelected(new Set([mark.id]))
      setWriting({ ...writing, id: mark.id })
    }
  }

  // The text stays as it is written; the focus goes back to its tool, which also puts a phone's keyboard away.
  const endWriting = () => {
    setWriting(null)
    textTool.current?.focus()
  }

  // Changing tool drops the cursor the Select tool set on the canvas, and the X.
  const pickTool = (next: Tool) => {
    // A pointer press in progress keeps the tool it started with until it is released: a tap on a tool waits.
    if (origin.current || gesture.current) return
    setTool(next)
    setWriting(null)
    setTipHover(false)
    setHoverId(null)
    if (canvasRef.current) canvasRef.current.style.cursor = ''
  }

  // The Fill checkbox shows the fill of a single selected box or ellipse, and otherwise the fill the next one gets.
  const fillShown = selectedItem && isFillable(selectedItem) ? Boolean(selectedItem.fill) : fill
  // Fill is set for the next box or ellipse drawn, and on the selected boxes and ellipses as one step.
  const chooseFill = (on: boolean) => {
    setFill(on)
    if (busy || gesture.current) return
    const ids = new Set(picked.filter((a) => isFillable(a) && Boolean(a.fill) !== on).map((a) => a.id))
    if (!ids.size) return
    setHistory((h) =>
      edit(
        h,
        h.present.map((a) => (ids.has(a.id) ? fillMark(a, on) : a)),
      ),
    )
  }

  const setNote = (note: string) => {
    // A pointer gesture in progress owns the picture until it is released: the note waits for it.
    if (!selectedItem || gesture.current) return
    const id = selectedItem.id
    // A note is written into the picture as it stands, without a step of its own.
    setHistory((h) =>
      replace(
        h,
        h.present.map((i) => (i.id === id ? { ...i, note: note.slice(0, ANNOTATION_TEXT_MAX) } : i)),
      ),
    )
  }

  // Deletes the selection: the Delete key and the X beside the rotate tip.
  const deleteSelected = () => {
    if (!picked.length || busy || gesture.current) return
    const gone = new Set(picked.map((a) => a.id))
    setHistory((h) =>
      edit(
        h,
        h.present.filter((a) => !gone.has(a.id)),
      ),
    )
    setSelected(new Set())
  }

  const travel = (step: 'undo' | 'redo') => {
    if (busy || gesture.current) return
    setHistory((h) => {
      const moved = step === 'undo' ? undo(h) : redo(h)
      return moved === h ? h : { ...moved, present: carryNotes(moved.present, h.present) }
    })
  }

  // The keys the canvas takes, read at the window (see the effect below): Escape clears a selection
  // before the dialog would close, and the other keys act unless a field has the focus, which keeps
  // its own typing and undo.
  const onKeyDown = (e: globalThis.KeyboardEvent) => {
    // The question in front of the canvas has the keys, and so has a word being composed (Japanese, Chinese).
    if (asking || composing(e)) return
    // A key pressed during a pointer gesture waits: the gesture commits its own step on release. A drawing
    // tool's press is a gesture too (its origin is set until release). Escape is still taken here, so the
    // dialog does not close on the picture while a button is held on the canvas, whatever the tool.
    if (busy || gesture.current || origin.current || held.current.size) {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
      }
      return
    }
    if (e.key === 'Escape' && writing) {
      e.preventDefault()
      e.stopPropagation()
      endWriting()
      return
    }
    if (e.key === 'Escape') {
      if (!picked.length) return
      e.preventDefault()
      e.stopPropagation()
      setSelected(new Set())
      return
    }
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return
    const mod = e.ctrlKey || e.metaKey
    const key = e.key.toLowerCase()
    if (mod && key === 'z') {
      e.preventDefault()
      travel(e.shiftKey ? 'redo' : 'undo')
    } else if (mod && key === 'y') {
      e.preventDefault()
      travel('redo')
    } else if (mod && key === 'a') {
      e.preventDefault()
      setSelected(new Set(items.map((a) => a.id)))
    } else if (!mod && (e.key === 'Delete' || e.key === 'Backspace') && picked.length) {
      e.preventDefault()
      deleteSelected()
    }
  }

  // Read at the window, in the capture phase: the keys reach the canvas whatever has the focus (a
  // button that becomes disabled drops it), and Escape is taken before the dialog closes on it.
  const keys = useRef(onKeyDown)
  keys.current = onKeyDown
  useEffect(() => {
    if (!file) return
    const listener = (e: globalThis.KeyboardEvent) => keys.current(e)
    window.addEventListener('keydown', listener, true)
    return () => window.removeEventListener('keydown', listener, true)
  }, [file])

  const attach = async () => {
    if (!bitmap || !file || busy) return
    // The picture this encode is for, and its size: the flattened image and the document go with it,
    // whichever picture the canvas is showing by the time the encode has finished.
    const shownFile = file
    const width = bitmap.width
    const height = bitmap.height
    // A pointer gesture still in progress is dropped, not committed: the attached picture is the committed
    // state, and the canvas ignores its pointers while the picture is being attached.
    gesture.current = null
    setPreview(null)
    setMarquee(null)
    setBusy(true)
    try {
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error(t('annotate.cannotDraw'))
      // No overlay: the selection is a tool on screen, never part of the picture. The rest is as large as it looks.
      paint(canvas, bitmap, items, null, pixelsPerPixel(canvasRef.current))
      const { type, extension, quality } = savedAs(shownFile)
      const blob = await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob(
          (made) => (made ? resolve(made) : reject(new Error(t('annotate.couldNotSave')))),
          type,
          quality,
        ),
      )
      // The attachment is the annotated render, under a name that says what it is. (i18n-ignore: a file extension)
      const name = `${shownFile.name.replace(/\.[^./\\]+$/, '')}.${extension}`
      onAttach(
        {
          file: new File([blob], name, { type, lastModified: Date.now() }),
          annotations: {
            version: 1,
            width,
            height,
            items: items.map((item) => ({ ...item, lines: undefined })),
          },
        },
        shownFile,
      )
    } catch (err) {
      toast.error(errorMessage(err, t('annotate.couldNotSave')))
    } finally {
      setBusy(false)
    }
  }

  const notes = shown.flatMap((item) => {
    const note = item.note?.trim()
    return note ? [{ id: item.id, note }] : []
  })

  const cursor =
    tool === 'select'
      ? 'cursor-default'
      : tool === 'note'
        ? 'cursor-pointer'
        : tool === 'text'
          ? 'cursor-text'
          : 'cursor-crosshair'

  // The room the picture has on screen. The window must fit the viewport, and on a phone the toolbar and the
  // notes wrap to more lines, so the picture takes whatever the rest of the window leaves and scales down.
  useLayoutEffect(() => {
    const frame = frameRef.current
    const dialog = frame?.closest<HTMLElement>('[data-slot="dialog-content"]')
    if (!frame || !dialog) return
    const fit = () => {
      // offsetHeight, not the box: the dialog's zoom-in animation scales its box, not its layout.
      const rest = dialog.offsetHeight - frame.offsetHeight
      setRoom(Math.max(FIT_MIN, window.innerHeight - rest - 2 * FIT_MARGIN - FRAME_CHROME))
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(dialog)
    window.addEventListener('resize', fit)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', fit)
    }
  }, [file, bitmap])

  // Nothing to annotate: the dialog leaves the page rather than sitting closed in it with a stale
  // picture, so a form's next step never finds it.
  if (!file) return null

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        // While the encode runs the picture is on its way out: a close request would leave it behind
        // and take whatever is queued after it with it, so Escape, the X and the backdrop wait.
        if (!next && !busy) cancel()
      }}
    >
      <DialogContent className="sm:max-w-4xl" finalFocus={finalFocus}>
        <DialogHeader>
          <div className="flex items-center gap-1">
            <DialogTitle>{t('annotate.title')}</DialogTitle>
            {/* A phone keeps its height for the picture: these three lines wait behind the icon there. */}
            <span className="-my-1 inline-flex sm:hidden">
              <InfoTip
                label={t('infoTip.about', { name: t('annotate.title') })}
                text={t('annotate.description', { name: file.name })}
              />
            </span>
          </div>
          <DialogDescription className="max-sm:sr-only">
            {t('annotate.description', { name: file.name })}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div
            role="toolbar"
            aria-label={t('annotate.toolbar')}
            className="flex flex-wrap items-center gap-1"
          >
            {TOOLS.map(({ tool: name, Icon }) => (
              <Tip key={name} content={t(`annotate.tool.${name}.hint`)}>
                <Button
                  ref={name === 'text' ? textTool : undefined}
                  type="button"
                  size="sm"
                  variant={tool === name ? 'secondary' : 'ghost'}
                  aria-pressed={tool === name}
                  onClick={() => pickTool(name)}
                  disabled={busy}
                  className={ICON_ON_PHONE}
                >
                  <Icon data-icon="inline-start" />{' '}
                  <span className="max-sm:sr-only">{t(`annotate.tool.${name}.label`)}</span>
                </Button>
              </Tip>
            ))}
            <span className="mx-1 h-5 w-px bg-border max-sm:hidden" aria-hidden="true" />
            <Tip content={t('annotate.colour')}>
              <input
                type="color"
                aria-label={t('annotate.colour')}
                value={color}
                onChange={(e) => setColor(e.target.value)}
                disabled={busy}
                className="h-7 w-8 cursor-pointer rounded-md border bg-background p-0.5"
              />
            </Tip>
            <Tip content={t('annotate.strokeWidth')}>
              <input
                type="range"
                aria-label={t('annotate.strokeWidth')}
                min={1}
                max={20}
                step={1}
                value={width}
                onChange={(e) => setWidth(Number(e.target.value))}
                disabled={busy}
                className="w-24 accent-primary max-sm:w-14"
              />
            </Tip>
            <label className="flex items-center gap-1.5 text-xs">
              <Checkbox checked={fillShown} onCheckedChange={chooseFill} disabled={busy} />
              {t('annotate.fill')}
            </label>
            {tool === 'text' && (
              <Input
                ref={textField}
                aria-label={t('annotate.tool.text.label')}
                value={written ? (written.text ?? '') : writing ? '' : text}
                maxLength={ANNOTATION_TEXT_MAX}
                onChange={(e) => write(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter' || composing(e) || !writing) return
                  e.preventDefault()
                  endWriting()
                }}
                // Another window in front is no reason to stop: the field is still the one with the focus then.
                onBlur={(e) => e.currentTarget !== document.activeElement && setWriting(null)}
                enterKeyHint="done"
                disabled={busy}
                placeholder={t('annotate.textToPlace')}
                className="h-7 w-48 max-sm:order-last max-sm:h-9 max-sm:w-full"
              />
            )}
            <span className="mx-1 h-5 w-px bg-border max-sm:hidden" aria-hidden="true" />
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => travel('undo')}
              disabled={!canUndo}
              className={ICON_ON_PHONE}
            >
              <Undo2 data-icon="inline-start" /> <span className="max-sm:sr-only">{t('annotate.undo')}</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => travel('redo')}
              disabled={!canRedo}
              className={ICON_ON_PHONE}
            >
              <Redo2 data-icon="inline-start" /> <span className="max-sm:sr-only">{t('annotate.redo')}</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                if (gesture.current) return
                setHistory((h) => edit(h, []))
                setSelected(new Set())
              }}
              disabled={!items.length || busy}
              className={ICON_ON_PHONE}
            >
              <TrashIcon data-icon="inline-start" />{' '}
              <span className="max-sm:sr-only">{t('annotate.clear')}</span>
            </Button>
          </div>
          <div className="flex items-center gap-2">
            <Label htmlFor="annotation-note" className="text-xs">
              {t('annotate.tool.note.label')}
            </Label>
            <Input
              ref={noteField}
              id="annotation-note"
              aria-label={t('annotate.tool.note.label')}
              value={selectedItem?.note ?? ''}
              maxLength={ANNOTATION_TEXT_MAX}
              onChange={(e) => setNote(e.target.value)}
              disabled={!selectedItem || busy}
              placeholder={selectedItem ? t('annotate.notePlaceholder') : t('annotate.notePlaceholderEmpty')}
              className="h-8 max-sm:placeholder:text-xs"
            />
          </div>
          <div
            ref={frameRef}
            className="flex items-center justify-center overflow-auto rounded-md border bg-muted/40 p-2"
          >
            {bitmap ? (
              <canvas
                ref={canvasRef}
                width={bitmap.width}
                height={bitmap.height}
                role="img"
                aria-label={t('annotate.canvas')}
                style={{ maxHeight: room ?? undefined }}
                className={cn('w-auto max-w-full touch-none border bg-white', cursor)}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={onPointerUp}
                onPointerLeave={onPointerLeave}
                onClick={onClick}
              />
            ) : (
              <p className="p-6 text-sm text-muted-foreground">
                {failed ? t('annotate.cannotOpen') : t('annotate.opening')}
              </p>
            )}
          </div>
          {notes.length > 0 && (
            // A long note (the field takes thousands of characters) scrolls here rather than growing
            // the dialog past the window, which would put the buttons below the edge.
            <div
              aria-label={t('annotate.notes')}
              className="max-h-24 overflow-y-auto text-xs wrap-anywhere text-muted-foreground"
            >
              <span className="font-medium text-foreground">{t('annotate.notes')}</span>
              <ol className="mt-1 space-y-0.5">
                {notes.map((item, i) => (
                  <li key={item.id}>
                    <span className="tabular-nums">{i + 1}.</span> {item.note}
                  </li>
                ))}
              </ol>
            </div>
          )}
        </div>
        <DialogFooter className="max-sm:flex-row max-sm:flex-wrap">
          {busy && (
            // Said outright, not only through greyed controls: what is drawn here goes into the
            // picture being encoded now, so edits made meanwhile would be silently left out.
            <p role="status" className="text-xs text-muted-foreground max-sm:basis-full sm:mr-auto">
              {t('annotate.locked')}
            </p>
          )}
          <Button
            type="button"
            variant="outline"
            onClick={onAttachOriginal}
            disabled={busy}
            className="max-sm:flex-auto"
          >
            {t('annotate.attachOriginal')}
          </Button>
          <Button type="button" onClick={attach} disabled={!bitmap || busy} className="max-sm:flex-auto">
            {busy ? t('annotate.attaching') : t('annotate.attach')}
          </Button>
        </DialogFooter>
        {question}
      </DialogContent>
    </Dialog>
  )
}

/**
 * The canvas step every attach point shares. A picture waits for `AnnotateImage` and joins the form
 * through `accept` once it is attached (or as it came, with Attach original); every other file joins
 * it as soon as the files picked before it have, so a batch keeps its pick order whichever of its
 * members opens the canvas. `annotationsOf` finds the document drawn on a pending file.
 */
export function useAnnotations(accept: (files: File[]) => void) {
  // The files waiting their turn, in pick order: `queue[0]` is the picture the canvas is open on,
  // when there is one, and the files picked after it wait behind it.
  const [queue, setQueue] = useState<File[]>([])
  // The same list, read and written between renders: two batches arriving together must not both
  // start from the list React has yet to update.
  const pending = useRef<File[]>([])
  // What had the focus when a picture came in: the canvas gives it back when it closes, so a form
  // driven from the keyboard carries on where it was.
  const finalFocus = useRef<HTMLElement | null>(null)
  const latest = useRef(accept)
  latest.current = accept
  const send = useCallback((files: File[]) => {
    if (files.length) latest.current(files)
  }, [])
  // Hands `accept` the files at the head that need no canvas, up to the next picture: a file with
  // nothing picked before it still waiting goes in at once.
  const drain = useCallback(() => {
    const ready: File[] = []
    while (pending.current.length && !annotatable(pending.current[0]!)) ready.push(pending.current.shift()!)
    send(ready)
    setQueue([...pending.current])
  }, [send])
  // Takes one picture out of the queue, by its own identity: a step that arrives for a picture the
  // canvas has already left finds nothing to take, so it can never stand in for the one behind it.
  const drop = (file: File) => {
    const at = pending.current.indexOf(file)
    if (at < 0) return false
    pending.current.splice(at, 1)
    return true
  }
  const next = (shown: File) => {
    if (!drop(shown)) return
    drain()
    // Nothing left to annotate: the focus goes back to whatever opened the canvas (the attach
    // button, the editor a picture was pasted into), so a form driven from the keyboard carries on.
    if (!pending.current.length) {
      const el = finalFocus.current
      if (el?.isConnected) requestAnimationFrame(() => el.focus())
    }
  }

  return {
    add: useCallback(
      (files: File[]) => {
        if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement)
          finalFocus.current = document.activeElement
        pending.current = [...pending.current, ...files]
        drain()
      },
      [drain],
    ),
    /** Where the focus goes when the canvas closes. */
    finalFocus,
    /** The picture the canvas is open on, if any. */
    current: queue[0] ?? null,
    /** The flattened picture and the notes drawn on it, for the picture the canvas was showing. */
    attach: (annotated: AnnotatedImage, shown: File) => {
      // A cancelled picture (or one the canvas left some other way) keeps the queue as it is, and the
      // picture behind it still gets its turn.
      if (!pending.current.includes(shown)) return
      keepAnnotations(annotated.file, annotated.annotations)
      send([annotated.file])
      next(shown)
    },
    /** The picture as it was picked, with nothing on it. */
    attachOriginal: () => {
      const picked = pending.current[0]
      if (!picked) return
      send([picked])
      next(picked)
    },
    /** The picture left out of the form. */
    cancel: () => {
      const shown = pending.current[0]
      if (shown) next(shown)
    },
  }
}
