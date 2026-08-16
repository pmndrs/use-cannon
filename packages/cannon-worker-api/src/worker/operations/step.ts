import { Quaternion, Vec3 } from 'cannon-es'

import type { CannonMessageMap, Observation, PropValue, Quad, Triplet, WorkerFrameMessage } from '../../types'
import type { State } from '../state'
import type { CannonWorkerGlobalScope } from '../types'

declare const self: CannonWorkerGlobalScope

// Pre-allocated buffers reused across frames to reduce GC pressure.
// After postMessage's synchronous structured clone completes, these are safe to reuse.
const observations: Observation[] = []
const bodyUuids: string[] = []

// Pool of reusable arrays for Vec3/Quaternion serialization
const tripletPool: Triplet[] = []
const quadPool: Quad[] = []

function serializeVec3(v: Vec3): Triplet {
  const arr = tripletPool.pop() || ([0, 0, 0] as Triplet)
  arr[0] = v.x
  arr[1] = v.y
  arr[2] = v.z
  return arr
}

function serializeQuat(q: Quaternion): Quad {
  const arr = quadPool.pop() || ([0, 0, 0, 0] as Quad)
  arr[0] = q.x
  arr[1] = q.y
  arr[2] = q.z
  arr[3] = q.w
  return arr
}

function recycleObservations() {
  for (let i = 0; i < observations.length; i++) {
    const value = observations[i][1]
    if (Array.isArray(value)) {
      if (value.length === 4) quadPool.push(value as Quad)
      else if (value.length === 3) tripletPool.push(value as Triplet)
    }
  }
  observations.length = 0
}

export const step = (
  state: State,
  { positions, props: { maxSubSteps, stepSize, timeSinceLastCalled }, quaternions }: CannonMessageMap['step'],
) => {
  state.world.step(stepSize, timeSinceLastCalled, maxSubSteps)

  for (let i = 0; i < state.world.bodies.length; i += 1) {
    const p = state.world.bodies[i].position
    const q = state.world.bodies[i].quaternion

    positions[3 * i + 0] = p.x
    positions[3 * i + 1] = p.y
    positions[3 * i + 2] = p.z

    quaternions[4 * i + 0] = q.x
    quaternions[4 * i + 1] = q.y
    quaternions[4 * i + 2] = q.z
    quaternions[4 * i + 3] = q.w
  }

  recycleObservations()

  for (const id of Object.keys(state.subscriptions)) {
    const [uuid, type, target = 'bodies'] = state.subscriptions[id]

    const { bodies, vehicles } = state

    const value =
      target === 'vehicles'
        ? // @ts-expect-error TODO: Differentiate these "types"
          vehicles[uuid].vehicle[type]
        : // @ts-expect-error TODO: Differentiate these "types"
          bodies[uuid][type]

    const serializableValue: PropValue<typeof type> =
      value instanceof Vec3
        ? serializeVec3(value)
        : value instanceof Quaternion
        ? serializeQuat(value)
        : value

    observations.push([
      Number(id),
      serializableValue,
      // @ts-expect-error TODO: Differentiate these "types"
      type,
    ])
  }

  const message: WorkerFrameMessage['data'] = {
    active: state.world.hasActiveBodies,
    observations,
    op: 'frame',
    positions,
    quaternions,
  }

  if (state.bodiesNeedSyncing) {
    bodyUuids.length = 0
    for (let i = 0; i < state.world.bodies.length; i++) {
      const uuid = state.world.bodies[i].uuid
      if (uuid) bodyUuids.push(uuid)
    }
    message.bodies = bodyUuids
    state.bodiesNeedSyncing = false
  }

  self.postMessage(message, [positions.buffer, quaternions.buffer])
}
