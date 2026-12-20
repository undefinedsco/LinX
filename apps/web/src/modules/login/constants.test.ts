import { afterEach, describe, expect, it } from 'vitest'
import {
  CLOUD_REGION_STORAGE_KEY,
  resolveDefaultCloudIdentityUrl,
  resolveInitialCloudRegion,
  setRememberedCloudRegion,
} from './constants'

describe('login identity defaults', () => {
  afterEach(() => {
    window.localStorage.removeItem(CLOUD_REGION_STORAGE_KEY)
  })

  it('routes the Guangzhou Web deployment to the Guangzhou identity service', () => {
    expect(resolveDefaultCloudIdentityUrl('undefineds-gz.sealosgzg.site'))
      .toBe('https://undefineds-gz-id.sealosgzg.site')
  })

  it('routes *.undefineds.cn to id.undefineds.cn and *.undefineds.co to id.undefineds.co', () => {
    expect(resolveDefaultCloudIdentityUrl('linx.undefineds.cn'))
      .toBe('https://id.undefineds.cn')
    expect(resolveDefaultCloudIdentityUrl('undefineds.cn'))
      .toBe('https://id.undefineds.cn')
    expect(resolveDefaultCloudIdentityUrl('linx.undefineds.co'))
      .toBe('https://id.undefineds.co')
    expect(resolveDefaultCloudIdentityUrl('undefineds.co'))
      .toBe('https://id.undefineds.co')
  })

  it('defaults offline desktop (file:) by system time zone and keeps .co as general fallback', () => {
    expect(resolveDefaultCloudIdentityUrl('', { protocol: 'file:', timeZone: 'Asia/Shanghai' }))
      .toBe('https://id.undefineds.cn')
    expect(resolveDefaultCloudIdentityUrl('', { protocol: 'file:', timeZone: 'America/Los_Angeles' }))
      .toBe('https://id.undefineds.co')
    expect(resolveDefaultCloudIdentityUrl('linx.sealosgzg.site'))
      .toBe('https://id.undefineds.co')
  })

  it('matches hosts case-insensitively', () => {
    expect(resolveDefaultCloudIdentityUrl('UNDEFINEDS-GZ.SEALOSGZG.SITE'))
      .toBe('https://undefineds-gz-id.sealosgzg.site')
    expect(resolveDefaultCloudIdentityUrl('LINX.UNDEFINEDS.CN'))
      .toBe('https://id.undefineds.cn')
  })

  it('remembers user-selected cloud region over host default', () => {
    expect(resolveInitialCloudRegion('https://id.undefineds.cn')).toBe('cn')
    expect(resolveInitialCloudRegion('https://id.undefineds.co')).toBe('co')

    setRememberedCloudRegion('cn')
    expect(resolveInitialCloudRegion('https://id.undefineds.co')).toBe('cn')

    setRememberedCloudRegion('co')
    expect(resolveInitialCloudRegion('https://id.undefineds.cn')).toBe('co')
  })
})
