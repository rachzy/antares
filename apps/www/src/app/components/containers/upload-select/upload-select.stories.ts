import {
  componentWrapperDecorator,
  type Meta,
  type StoryObj,
} from '@storybook/angular';
import { uploadedCurve } from '../../../../stories/fixtures';
import { UploadPanel, uploadErrors, type UploadState } from './upload-select';

export default {
  title: 'Pipeline/0 Select/Upload',
  component: UploadPanel,
  decorators: [
    componentWrapperDecorator(
      (story) =>
        `<section class="bg-card border-border mx-auto w-full max-w-[27.5rem] rounded-2xl border p-6 shadow-xl">${story}</section>`,
    ),
  ],
} satisfies Meta<UploadPanel>;
type Story = StoryObj<UploadPanel>;
const file = { name: uploadedCurve.name, size: uploadedCurve.size };
const panel = (state: UploadState, home = false): Story => ({
  args: { state, home },
});
const validating: UploadState = { ...file, phase: 'validating', step: 3 };
const uploading: UploadState = { ...file, phase: 'uploading', loaded: 315000 };
const noStar: UploadState = {
  ...file,
  phase: 'rejected',
  step: 5,
  error: uploadErrors['identity'],
};
export const Empty = panel({ phase: 'empty' });
export const DragOver = panel({ phase: 'drag' });
export const Uploading = panel(uploading);
export const Validating = panel(validating);
export const Opening = panel({ ...file, phase: 'opening', step: 5 });
export const InvalidFits = panel({
  ...file,
  phase: 'rejected',
  step: 1,
  error: uploadErrors['fits'],
});
export const UnreadableColumns = panel({
  ...file,
  phase: 'rejected',
  step: 3,
  error: uploadErrors['columns'],
});
export const WrongType = panel({
  phase: 'empty',
  error: 'kepler-1.csv is not a FITS file. Choose a file ending in .fits.',
});
export const TooLarge = panel({
  phase: 'empty',
  error: 'This file is too large. Choose a file up to 50 MB.',
});
export const Interrupted = panel({
  ...uploading,
  phase: 'failed',
  error:
    'The connection dropped. Trying again starts the upload from the beginning.',
});
export const TargetPixelFile = panel({
  ...file,
  name: 'kplr011446443-2010174085026_lpd-targ.fits',
  phase: 'rejected',
  step: 2,
  error: uploadErrors['pixels'],
});
export const NotEnoughData = panel({
  ...file,
  phase: 'rejected',
  step: 4,
  error: uploadErrors['coverage'],
});
export const NoStar = panel(noStar);
export const WelcomeEmpty = panel({ phase: 'empty' }, true);
export const WelcomeUploading = panel(uploading, true);
export const WelcomeValidating = panel(validating, true);
export const WelcomeRejected = panel(noStar, true);
