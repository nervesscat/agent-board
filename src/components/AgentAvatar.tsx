import { nameParts } from '#/lib/actorName'
import { characterPicture } from '#/lib/characterPictures'
import { characterOf } from '#/lib/characters'
import { type AgentFace, useProjectAgent } from '#/lib/project'
import { pictureUrl } from '#/lib/pictures'
import { cn } from '#/lib/utils'

/** A hairline around a character, so a pale one does not melt into a light page, nor a dark one into a dark page. */
export const CHARACTER_EDGE =
  'drop-shadow-[0_0_0.5px_rgb(11_43_34/0.75)] dark:drop-shadow-[0_0_0.5px_rgb(255_255_255/0.45)]'

/** A project agent's face: its uploaded picture, or its character when it has none. */
export function AgentAvatar({
  agent,
  className = 'size-4',
}: {
  agent: Pick<AgentFace, 'id' | 'avatarUrl' | 'character'>
  className?: string
}) {
  if (agent.avatarUrl)
    return (
      <img
        src={pictureUrl(agent.avatarUrl, 'small')}
        alt=""
        className={cn('shrink-0 rounded-full object-cover', className)}
      />
    )
  const character = characterOf(agent)
  return (
    <img
      src={characterPicture(character, 'small')}
      alt=""
      draggable={false}
      data-character={character}
      className={cn('shrink-0 object-contain', CHARACTER_EDGE, className)}
    />
  )
}

/**
 * The face before a name, where the name is one of the project's agents, or the one it works as under another
 * (`orch/verify` is `verify`); nothing for any other name.
 */
export function FaceOf({ name, className }: { name: string; className?: string }) {
  const own = useProjectAgent(name)
  const under = useProjectAgent(nameParts(name).leaf)
  const agent = own ?? under
  return agent ? <AgentAvatar agent={agent} className={className} /> : null
}
