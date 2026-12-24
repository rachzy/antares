import {
  componentWrapperDecorator,
  type Meta,
  type StoryObj,
} from '@storybook/angular';
import { uploadedCurve } from '../../../../stories/fixtures';
import { UploadSummaryView } from './upload-select';
export default {
  title: 'Pipeline/0 Select/Uploaded file',
  component: UploadSummaryView,
  decorators: [
    componentWrapperDecorator(
      (story) =>
        `<div class="bg-card mx-auto w-full max-w-sm rounded-xl p-4">${story}</div>`,
    ),
  ],
} satisfies Meta<UploadSummaryView>;
export const Ready: StoryObj<UploadSummaryView> = {
  args: { curve: uploadedCurve },
};
export const Running: StoryObj<UploadSummaryView> = {
  args: { curve: uploadedCurve, busy: true },
};
