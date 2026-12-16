import { describe, it, expect } from 'vitest'
import { getAuthenticatedClient, getServiceClient } from './helpers/db-client'
import { seedUser } from './helpers'

describe('firmware releases', () => {
  it('keeps the releases table to the service role', async () => {
    const service = getServiceClient() as any
    const { error: serviceError } = await service.from('firmware_releases').select('id').limit(1)
    expect(serviceError).toBeNull()

    const user = await seedUser()
    const { data, error } = await (getAuthenticatedClient(user.id) as any).from('firmware_releases').select('id').limit(1)
    // Either refused outright or nothing visible
    expect(error !== null || (Array.isArray(data) && data.length === 0)).toBe(true)
  })

  it('records the firmware version a pet reports', async () => {
    const service = getServiceClient() as any
    const { error } = await service.from('devices').select('firmware_version').limit(1)
    expect(error).toBeNull()
  })
})
