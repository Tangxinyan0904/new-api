/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
import { useMutation, useQuery } from '@tanstack/react-query'
import {
  Aperture,
  Image as ImageIcon,
  Loader2,
  WandSparkles,
} from 'lucide-react'
import { useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { useStore } from 'zustand'

import { EmptyState } from '@/components/empty-state'
import { ErrorState } from '@/components/error-state'
import { ImageFilePicker } from '@/components/image-file-picker'
import { SectionPageLayout } from '@/components/layout'
import { LoadingState } from '@/components/loading-state'
import { PasswordInput } from '@/components/password-input'
import { Button } from '@/components/ui/button'
import { Combobox } from '@/components/ui/combobox'
import { Label } from '@/components/ui/label'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { Textarea } from '@/components/ui/textarea'
import { TitledCard } from '@/components/ui/titled-card'
import { getUserGroups, getUserModels } from '@/features/playground/api'
import { addImageFiles, pastedImages } from '@/lib/image-selection'
import { getServerErrorMessage } from '@/lib/server-error-message'
import { useAuthStore } from '@/stores/auth-store'
import { createImageStudioDraftStore } from '@/stores/image-studio-draft-store'

import { generateImages } from './api'
import { ImageResults } from './image-results'
import { ModelSettings } from './model-settings'
import {
  openDesignFamily,
  referenceLimit,
  supportsCompression,
  validSeed,
  validCustomSize,
  validCompression,
} from './parameters'
import { StudioPricePreview } from './price-preview'
import { useStudioRequestURLs } from './request-url'
import { useStudioGallery } from './use-studio-gallery'

export function ImageStudio() {
  const { t } = useTranslation()
  const userID = useAuthStore((s) => s.auth.user?.id)
  return (
    <SectionPageLayout className='image-studio-page'>
      <SectionPageLayout.Title>{t('Image studio')}</SectionPageLayout.Title>
      <SectionPageLayout.Content>
        {userID != null && <StudioForm key={userID} userID={userID} />}
      </SectionPageLayout.Content>
    </SectionPageLayout>
  )
}

function StudioForm({ userID }: { userID: number }) {
  const { t } = useTranslation()
  const [draftStore] = useState(() => createImageStudioDraftStore(userID))
  const { draft, update } = useStore(draftStore)
  const { group, model, prompt, selectedURL, authMode, values } = draft
  const [keyEntry, setKeyEntry] = useState<{
    address: string
    value: string
  } | null>(null)
  const keyInput = useRef<HTMLInputElement>(null)
  const { addresses, loading: loadingURLs } = useStudioRequestURLs()
  const savedAddress = addresses.find((address) => address.url === selectedURL)
  const requestAddress = savedAddress ?? addresses[0]
  const requestURL = requestAddress.url
  const useGatewayKey = authMode === 'api-key'
  const activeKey = keyEntry?.address === requestURL ? keyEntry.value : ''
  const resolvingURL = Boolean(selectedURL && !savedAddress && loadingURLs)
  const groups = useQuery({
    queryKey: ['image-studio', 'groups', userID],
    queryFn: getUserGroups,
    select: (list) => list.filter((g) => g.value.includes('生图')),
  })
  const allowedGroup = groups.data?.some((g) => g.value === group) ? group : ''
  const models = useQuery({
    queryKey: ['image-studio', 'models', userID, allowedGroup],
    queryFn: () => getUserModels(allowedGroup),
    enabled: !!allowedGroup,
  })
  const activeModel =
    allowedGroup && models.data?.some((m) => m.value === model) ? model : ''
  const maxReferences = referenceLimit(activeModel)
  const [references, setReferences] = useState<File[]>([])
  const [dragging, setDragging] = useState(false)
  const submitting = useRef(false)
  const gallery = useStudioGallery(userID)
  const generation = useMutation({
    onSuccess: (images) => {
      void gallery.remember(images)
    },
    onSettled: () => {
      submitting.current = false
    },
    mutationFn: () => {
      // Read only the live field so the credential is never a cached mutation variable.
      const apiKey = useGatewayKey ? keyInput.current?.value.trim() : undefined
      if (
        useGatewayKey &&
        (!apiKey || keyInput.current?.dataset.address !== requestURL)
      ) {
        throw new Error(t('Enter a valid API key for this address.'))
      }
      return generateImages(
        allowedGroup,
        activeModel,
        prompt.trim(),
        values,
        requestURL,
        apiKey,
        ...(references.length ? [references] : [])
      )
    },
    retry: false,
  })
  const busy = generation.isPending
  const family = openDesignFamily(activeModel)
  const custom = !family && values.size === 'custom'
  const sizeOK = !custom || validCustomSize(values.customSize ?? '')
  const compressionOK =
    !!family ||
    !supportsCompression(values.output_format) ||
    validCompression(values.compression)
  const ready =
    !!activeModel &&
    !!prompt.trim() &&
    (!useGatewayKey || !!activeKey.trim()) &&
    sizeOK &&
    compressionOK &&
    (family !== 'seedream55' || validSeed(values.seed)) &&
    references.length <= maxReferences &&
    !busy &&
    !resolvingURL
  function changeValue(key: string, value: string) {
    const next = { ...values, [key]: value }
    if (
      key === 'output_format' &&
      value === 'jpeg' &&
      next.background === 'transparent'
    ) {
      delete next.background
    }
    update({ values: next })
  }
  function changeRequestURL(url: string) {
    setReferences([])
    setKeyEntry(null)
    update({ selectedURL: url })
    if (generation.isError) generation.reset()
  }
  function changeReferences(files: File[]) {
    if (busy) return
    setReferences(files)
    if (files.length !== 1 && values.task) changeValue('task', '')
  }
  function addReferences(files: File[]) {
    if (busy || !maxReferences) return
    const result = addImageFiles(
      references,
      files,
      maxReferences,
      15 << 20,
      32 << 20
    )
    if (result.error) toast.error(t(result.error.key, result.error.params))
    if (result.accepted.length !== references.length) {
      changeReferences(result.accepted)
    }
  }
  function submit(e: FormEvent) {
    e.preventDefault()
    if (ready && !submitting.current) {
      submitting.current = true
      generation.mutate()
    }
  }
  let controls
  if (groups.isPending) {
    controls = <LoadingState />
  } else if (groups.isError) {
    controls = (
      <ErrorState
        description={getServerErrorMessage(groups.error)}
        onRetry={() => void groups.refetch()}
      />
    )
  } else if (!groups.data.length) {
    controls = (
      <EmptyState
        icon={ImageIcon}
        title={t('No image generation groups available')}
        description={t(
          'Ask an administrator for access to a group with 生图 in its name.'
        )}
        bordered
      />
    )
  } else {
    controls = (
      <TitledCard
        title={t('Generation settings')}
        icon={<WandSparkles />}
        disableHoverEffect
      >
        <form
          className='space-y-5'
          onSubmit={submit}
          onPaste={(event) => {
            if (!maxReferences) return
            const files = pastedImages(event)
            if (files.length) {
              event.preventDefault()
              addReferences(files)
            }
          }}
          onDragOver={(event) => {
            if (!maxReferences || !event.dataTransfer.types.includes('Files')) {
              return
            }
            event.preventDefault()
            setDragging(!busy)
          }}
          onDragLeave={(event) => {
            if (
              !(event.relatedTarget instanceof Node) ||
              !event.currentTarget.contains(event.relatedTarget)
            ) {
              setDragging(false)
            }
          }}
          onDrop={(event) => {
            if (!maxReferences || !event.dataTransfer.files.length) return
            event.preventDefault()
            setDragging(false)
            addReferences([...event.dataTransfer.files])
          }}
        >
          <div className='studio-address min-w-0 space-y-2 [&_[data-slot=native-select-wrapper]]:w-full'>
            <Label htmlFor='studio-request-url'>{t('Request URL')}</Label>
            <NativeSelect
              id='studio-request-url'
              value={requestURL}
              onChange={(event) => changeRequestURL(event.target.value)}
              disabled={busy}
            >
              {addresses.map((address) => (
                <NativeSelectOption key={address.url} value={address.url}>
                  {address.label
                    ? `${address.label} · ${address.url}`
                    : address.url}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <span className='studio-address-display hidden' aria-hidden='true'>
              {requestAddress.label && <span>{requestAddress.label}</span>}
              <span className='font-mono'>{requestURL}</span>
            </span>
          </div>
          <div className='grid gap-3 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2 [&_[data-slot=native-select-wrapper]]:w-full'>
            <div className='min-w-0 space-y-2'>
              <Label htmlFor='studio-auth-method'>
                {t('Authentication Method')}
              </Label>
              <NativeSelect
                id='studio-auth-method'
                value={authMode}
                disabled={busy}
                onChange={(event) => {
                  const mode = event.currentTarget.value
                  if (mode !== 'account' && mode !== 'api-key') return
                  setKeyEntry(null)
                  changeReferences([])
                  update({ authMode: mode })
                  if (generation.isError) generation.reset()
                }}
              >
                <NativeSelectOption value='account'>
                  {t('Site account')}
                </NativeSelectOption>
                <NativeSelectOption value='api-key'>
                  {t('API Key')}
                </NativeSelectOption>
              </NativeSelect>
            </div>
            {useGatewayKey && (
              <div className='min-w-0 space-y-2'>
                <Label htmlFor='studio-api-key'>{t('API Key')}</Label>
                <PasswordInput
                  key={requestURL}
                  ref={keyInput}
                  id='studio-api-key'
                  disabled={busy || resolvingURL}
                  data-address={requestURL}
                  autoComplete='off'
                  autoCapitalize='none'
                  spellCheck={false}
                  aria-describedby='studio-api-key-hint'
                  value={activeKey}
                  onChange={(e) =>
                    setKeyEntry({
                      address: requestURL,
                      value: e.currentTarget.value,
                    })
                  }
                />
              </div>
            )}
            {useGatewayKey && (
              <p
                id='studio-api-key-hint'
                className='text-muted-foreground col-span-full text-xs'
              >
                {t(
                  'Use a key from the selected API address. Its group and billing apply. The key is cleared when you change addresses or leave this page.'
                )}
              </p>
            )}
          </div>
          <div className='grid gap-3 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2'>
            <div className='min-w-0 space-y-2'>
              <Label htmlFor='studio-group'>{t('Group')}</Label>
              <Combobox
                id='studio-group'
                aria-label={t('Group')}
                placeholder={t('Select a group')}
                disabled={busy}
                options={groups.data}
                value={allowedGroup}
                onValueChange={(v) => {
                  setReferences([])
                  update({ group: v ?? '', model: '', values: {} })
                }}
              />
            </div>
            <div className='min-w-0 space-y-2'>
              <Label htmlFor='studio-model'>{t('Model')}</Label>
              <Combobox
                id='studio-model'
                aria-label={t('Model')}
                placeholder={t('Select model')}
                disabled={busy || !allowedGroup || !models.data?.length}
                options={allowedGroup ? (models.data ?? []) : []}
                value={activeModel}
                onValueChange={(v) => {
                  setReferences([])
                  update({ model: v ?? '', values: {} })
                }}
              />
              {allowedGroup && models.isFetching && (
                <span role='status' className='text-muted-foreground text-xs'>
                  {t('Loading...')}
                </span>
              )}
              {allowedGroup && models.isSuccess && !models.data.length && (
                <span role='status' className='text-xs'>
                  {t('No models available')}
                </span>
              )}
            </div>
          </div>
          {activeModel && (
            <StudioPricePreview
              group={allowedGroup}
              model={activeModel}
              values={values}
              prompt={prompt}
              referenceOnly={useGatewayKey}
            />
          )}
          {allowedGroup && models.isError && (
            <ErrorState
              description={getServerErrorMessage(models.error)}
              onRetry={() => void models.refetch()}
            />
          )}
          <div className='space-y-2'>
            <Label htmlFor='studio-prompt'>{t('Image prompt')}</Label>
            <Textarea
              id='studio-prompt'
              className='min-h-32 resize-y'
              value={prompt}
              disabled={busy}
              onChange={(e) => update({ prompt: e.target.value })}
              placeholder={t('Describe the image you want to create…')}
              required
            />
          </div>
          {maxReferences > 0 && (
            <fieldset
              data-dragging={dragging}
              className='border-border data-[dragging=true]:bg-primary/5 data-[dragging=true]:border-primary min-w-0 rounded-xl border border-dashed px-3 pt-2 pb-3 transition-colors'
            >
              <legend className='px-1 text-sm font-medium'>
                {t('Reference images')}{' '}
                <span className='text-muted-foreground text-xs tabular-nums'>
                  {references.length}/{maxReferences}
                </span>
              </legend>
              <ImageFilePicker
                value={references}
                onAdd={addReferences}
                onChange={changeReferences}
                maxFiles={maxReferences}
                disabled={busy}
                hint={t(
                  'Drop or paste PNG, JPEG or WebP images. Up to 15 MB each and 32 MB in total.'
                )}
              />
            </fieldset>
          )}
          {activeModel && (
            <ModelSettings
              references={references.length}
              model={activeModel}
              values={values}
              disabled={busy}
              onChange={changeValue}
            />
          )}
          <Button type='submit' className='w-full' disabled={!ready}>
            {busy ? <Loader2 className='animate-spin' /> : <WandSparkles />}
            {busy ? t('Generating images…') : t('Generate image')}
          </Button>
        </form>
      </TitledCard>
    )
  }
  return (
    <div className='mx-auto grid w-full max-w-6xl items-start gap-5 pb-6 lg:grid-cols-[minmax(20rem,0.9fr)_minmax(0,1.1fr)]'>
      {controls}
      <TitledCard
        className='image-results-card'
        title={t('Generated images')}
        icon={<Aperture />}
        disableHoverEffect
      >
        <div aria-live='polite' aria-busy={busy}>
          <ImageResults
            key={generation.data?.[0]?.id ?? 'history'}
            history={gallery.history.data}
            historyError={gallery.history.isError}
            onRetryHistory={() => void gallery.history.refetch()}
            failedIDs={gallery.failedIDs}
            onRemove={gallery.remove}
            pending={busy}
            error={generation.error}
            images={generation.data}
            onUseCurrentSite={
              requestURL !== addresses[0].url
                ? () => changeRequestURL(addresses[0].url)
                : undefined
            }
          />
        </div>
      </TitledCard>
    </div>
  )
}
