import { RoomCodeSchema } from '@cg-poker/shared'

export function roomPath(code: string): string {
  return `/room/${code}`
}

export function readRoute(path: string) {
  if (path === '/') return { kind: 'home' } as const

  const code = RoomCodeSchema.safeParse(/^\/room\/([^/]+)\/?$/u.exec(path)?.[1])
  return code.success
    ? { kind: 'room', code: code.data } as const
    : { kind: 'invalid' } as const
}
