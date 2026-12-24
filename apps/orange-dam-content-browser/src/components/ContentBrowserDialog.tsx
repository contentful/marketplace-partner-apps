import { useDefaultCBSConfig } from '@/utils/hooks';
import { DialogAppSDK } from '@contentful/app-sdk';
import { useSDK } from '@contentful/react-apps-toolkit';
import { useEffect } from 'react';

const MAX_RETRIES = 3;
const DEFAULT_RETRY_DELAY_MS = 500;
const REQUEST_TIMEOUT_MS = 10000;

interface VerifyAssetLinkResult {
  asset: OrangeDamAssetInfo;
  isValid: boolean;
  error?: string;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const getRetryDelayFromHeader = (response: Response): number => {
  const retryAfter = response.headers.get('retry-after');
  if (!retryAfter) {
    return DEFAULT_RETRY_DELAY_MS;
  }

  // Retry-After can be a number of seconds or an HTTP-date
  const seconds = parseInt(retryAfter, 10);
  if (!isNaN(seconds)) {
    return seconds * 1000;
  }

  // Try parsing as HTTP-date
  const date = Date.parse(retryAfter);
  if (!isNaN(date)) {
    const delay = date - Date.now();
    return delay > 0 ? delay : DEFAULT_RETRY_DELAY_MS;
  }

  return DEFAULT_RETRY_DELAY_MS;
};

const verifyAssetLink = async (asset: OrangeDamAssetInfo, retries = MAX_RETRIES): Promise<VerifyAssetLinkResult> => {
  const assetLink = asset.imageUrl;
  if (!assetLink) {
    return { asset, isValid: false, error: 'No asset link available' };
  }

  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(assetLink, { method: 'HEAD', signal: controller.signal });

      if (response.ok) {
        return { asset, isValid: true };
      }

      if (response.status === 503) {
        if (attempt < retries) {
          const retryDelay = getRetryDelayFromHeader(response);
          await sleep(retryDelay);
          continue;
        }
        return { asset, isValid: false, error: 'Server is temporarily unavailable. Please try again later.' };
      }

      if (response.status === 404) {
        return { asset, isValid: false, error: 'Asset not found. It may have been moved or deleted.' };
      }

      if (response.status === 401 || response.status === 403) {
        return { asset, isValid: false, error: 'Access denied. Please check your permissions.' };
      }

      return { asset, isValid: false, error: `Unable to access asset (Error ${response.status})` };
    } catch (e) {
      if (attempt < retries) {
        await sleep(DEFAULT_RETRY_DELAY_MS);
        continue;
      }
      return { asset, isValid: false, error: 'Network connection failed. Please check your internet connection.' };
    } finally {
      window.clearTimeout(timeoutId);
    }
  }

  return { asset, isValid: false, error: 'Verification failed' };
};

const ContentBrowserDialog = () => {
  const sdk = useSDK<DialogAppSDK>();
  const defaultConfig = useDefaultCBSConfig();

  useEffect(() => {
    console.info('Content Browser Dialog initialized with parameters:', {
      sdkParameters: sdk.parameters,
      defaultConfig: defaultConfig,
    });

    window.OrangeDAMContentBrowser.open({
      ...defaultConfig,
      onAssetSelected: async (assets) => {
        if (!assets?.length) {
          sdk.dialogs.openAlert({
            title: 'No asset selected',
            message: 'No valid asset was selected. Please select an asset to proceed.',
          });
          sdk.close();
          return;
        }

        const verificationResults = await Promise.all(assets.map((asset) => verifyAssetLink(asset)));

        const failedAssets: { title: string; error: string }[] = verificationResults
          .filter((result) => !result.isValid)
          .map((result) => {
            const title = (result.asset.extraFields?.['CoreField.TitleWithFallback'] as string) || 'Unknown';
            return { title, error: result.error || 'Unknown error' };
          });

        // Show warning for failed assets
        if (failedAssets.length > 0) {
          const failedMessages = failedAssets.map((f) => `• ${f.title}: ${f.error}`).join('\n');
          sdk.dialogs.openAlert({
            title: 'Failed to load some assets',
            message: `The following assets could not be loaded:\n${failedMessages}`,
          });
          sdk.close();
        } else {
          sdk.close(assets[0]);
        }
      },
      extraFields: [
        ...(defaultConfig.extraFields ?? []),
        'Document.Identifier',
        'CoreField.OriginalFilename',
        'CoreField.Title',
        'CoreField.alternative-description',
        'CoreField.Description',
        'CoreField.TitleWithFallback',
        'CoreField.DocType',
        'CoreField.LargeSizePreview',
        'CoreField.OriginalPreview',
        'Document.FileExtension',
        'ScrubUrl',
      ],
      containerId: 'orange-dam-content-browser',
      pluginName: 'Orange Logic Content Browser',
      showCollections: true,
    });
  }, []);

  return <div id="orange-dam-content-browser" className="w-full h-svh"></div>;
};

export default ContentBrowserDialog;
