import React, { useState, useRef } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { motion, useReducedMotion } from 'framer-motion';
import { api } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { Modal } from '../../components/common/Modal';
import { compressAndStripPhoto, formatBytesKb } from '../../utils/imageCompress';
import {
  UtensilsCrossed,
  ArrowLeft,
  AlertCircle,
  CheckCircle2,
  Sparkles,
  Camera,
  Upload,
  Trash2,
  AlertTriangle,
  ShieldCheck,
} from 'lucide-react';

interface UploadedPhotoState {
  imageUrl: string;
  photoPublicId: string;
  photoToken: string;
  originalBytes: number;
  compressedBytes: number;
  dimensions: string;
  aiSuggestion: {
    status: 'OK' | 'UNAVAILABLE';
    isFood: boolean | null;
    suggestedTitle: string | null;
    suggestedCategory: string | null;
    reason: string | null;
    warning: string | null;
  };
}

interface MismatchModalState {
  isOpen: boolean;
  isFood: boolean | null;
  suggestedTitle: string | null;
  suggestedCategory: string | null;
  reason: string | null;
  checkToken: string;
}

const normalizeTitle = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase();

export const CreateDonationPage: React.FC = () => {
  const shouldReduceMotion = useReducedMotion();
  const { user } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();

  const titleInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);

  const [title, setTitle] = useState('');
  const [category, setCategory] = useState('Cooked Meals');
  const [quantity, setQuantity] = useState('');
  const [description, setDescription] = useState('');
  const [dietaryInfo, setDietaryInfo] = useState('Vegetarian, Standard Food Safety Compliant');
  const [storageRequirement, setStorageRequirement] = useState('Ambient Room Temperature');

  // Dates formatted in the browser's local timezone for datetime-local inputs
  const toLocalDatetimeInput = (date: Date): string => {
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  };
  const nowStr = toLocalDatetimeInput(new Date());
  const futureStr = toLocalDatetimeInput(new Date(Date.now() + 6 * 3600000));

  const [preparationDate, setPreparationDate] = useState(nowStr);
  const [collectionDeadline, setCollectionDeadline] = useState(futureStr);
  const [pickupLocation, setPickupLocation] = useState(user?.address || '');
  const [pickupInstructions, setPickupInstructions] = useState('');

  // Required real donor photo state (no stock/preset URLs)
  const [uploadedPhoto, setUploadedPhoto] = useState<UploadedPhotoState | null>(null);
  const [photoUploading, setPhotoUploading] = useState(false);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [cachedCheck, setCachedCheck] = useState<{
    photoPublicId: string;
    titleNormalized: string;
    category: string;
    matchStatus: 'MATCH' | 'MISMATCH' | 'NOT_CHECKED';
    isFood: boolean | null;
    suggestedTitle: string | null;
    suggestedCategory: string | null;
    reason: string | null;
    warning: string | null;
    checkToken: string;
  } | null>(null);
  const [mismatchModal, setMismatchModal] = useState<MismatchModalState | null>(null);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Optional AI Smart Fill state (never auto-submits)
  const [aiSentence, setAiSentence] = useState('');
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiSummary, setAiSummary] = useState<{
    filledCount: number;
    missingLabels: string[];
    warnings: string[];
  } | null>(null);

  const categories = [
    'Cooked Meals',
    'Bakery & Bread',
    'Packaged & Canned',
    'Produce & Fruits',
    'Dairy & Eggs',
    'Beverages',
    'Other',
  ];

  const fieldLabels: Record<string, string> = {
    title: 'Title',
    category: 'Category',
    quantity: 'Quantity',
    preparationTime: 'Preparation Time',
    deadline: 'Collection Deadline',
  };

  const handleSmartFill = async () => {
    const trimmed = aiSentence.trim();
    if (trimmed.length < 5) {
      setAiError('Please enter at least 5 characters describing the food.');
      return;
    }

    try {
      setAiLoading(true);
      setAiError(null);
      setAiSummary(null);

      const res = await api.donations.aiDraft(trimmed);
      const { draft, filledFields, missingFields, warnings } = res;

      setTitle(draft.title ?? '');
      if (draft.category && categories.includes(draft.category)) {
        setCategory(draft.category);
      }
      setQuantity(draft.quantity ?? '');
      setPreparationDate(draft.preparationTime ?? '');
      setCollectionDeadline(draft.deadline ?? '');
      setCachedCheck(null);

      setAiSummary({
        filledCount: filledFields.length,
        missingLabels: missingFields.map((f) => fieldLabels[f] || f),
        warnings: warnings || [],
      });

      toast.info('Form Updated by AI', 'Please review every field below before publishing.');
    } catch (err: any) {
      setAiError(
        err.message || 'AI smart listing is unavailable right now. Please fill in the form manually.'
      );
    } finally {
      setAiLoading(false);
    }
  };

  const handlePhotoSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    // Reset input so choosing the same file again still triggers onChange
    e.target.value = '';
    if (!file) return;

    setPhotoError(null);
    setError(null);
    setPhotoUploading(true);

    try {
      // Remove previous unsaved photo best-effort to save free Cloudinary credits
      const previousToken = uploadedPhoto?.photoToken;

      const compressed = await compressAndStripPhoto(file);
      const res = await api.donations.uploadPhoto(compressed.dataUrl);

      if (previousToken) {
        api.donations.deletePhoto(previousToken).catch(() => undefined);
      }

      setUploadedPhoto({
        imageUrl: res.imageUrl,
        photoPublicId: res.photoPublicId,
        photoToken: res.photoToken,
        originalBytes: compressed.originalBytes,
        compressedBytes: compressed.compressedBytes,
        dimensions: `${compressed.width}×${compressed.height}`,
        aiSuggestion: res.aiSuggestion,
      });
      setCachedCheck(null);

      if (res.aiSuggestion?.status === 'OK' && res.aiSuggestion.isFood === false) {
        toast.info(
          'Photo Check Notice',
          'This photo may not show food. Please upload a clear photo of the food item.'
        );
      } else if (res.aiSuggestion?.status === 'OK' && res.aiSuggestion.suggestedTitle) {
        toast.success(
          'Photo Uploaded',
          `AI suggests: "${res.aiSuggestion.suggestedTitle}". You can apply it below.`
        );
      } else {
        toast.success('Photo Uploaded', 'Location data stripped before upload.');
      }
    } catch (err: any) {
      setPhotoError(err.message || 'Could not upload photo. Please try again.');
    } finally {
      setPhotoUploading(false);
    }
  };

  const handleRemovePhoto = () => {
    if (!uploadedPhoto) return;
    const tokenToDelete = uploadedPhoto.photoToken;
    setUploadedPhoto(null);
    setCachedCheck(null);
    setPhotoError(null);
    api.donations.deletePhoto(tokenToDelete).catch(() => undefined);
  };

  const applyAiSuggestion = () => {
    if (!uploadedPhoto?.aiSuggestion) return;
    const { suggestedTitle, suggestedCategory } = uploadedPhoto.aiSuggestion;
    if (suggestedTitle) setTitle(suggestedTitle);
    if (suggestedCategory && categories.includes(suggestedCategory)) {
      setCategory(suggestedCategory);
    }
    setCachedCheck(null);
    toast.info('Suggestion Applied', 'Please double-check the name and category.');
  };

  const publishDonationWithToken = async (
    checkToken: string,
    acknowledgeMismatch: boolean
  ) => {
    if (!uploadedPhoto) return;

    const res = await api.donations.create({
      title: title.trim(),
      category,
      quantity: quantity.trim(),
      description: description.trim(),
      dietaryInfo,
      storageRequirement,
      preparationDate: new Date(preparationDate).toISOString(),
      collectionDeadline: new Date(collectionDeadline).toISOString(),
      pickupLocation: pickupLocation.trim(),
      pickupInstructions,
      photoToken: uploadedPhoto.photoToken,
      photoCheckToken: checkToken,
      acknowledgeMismatch,
    });

    if (acknowledgeMismatch) {
      toast.info(
        'Published & Flagged for Admin',
        'Your listing is live and queued for admin photo review.'
      );
    } else {
      toast.success('Food Listing Published!', res.message);
    }
    navigate('/donor');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!uploadedPhoto) {
      setError('A real photo of the food is required to publish a listing.');
      setPhotoError('Please upload or take a real photo of the food above.');
      return;
    }

    if (!title.trim() || !quantity.trim() || !description.trim() || !pickupLocation.trim()) {
      setError('Please fill in all mandatory fields.');
      return;
    }

    const prepTime = new Date(preparationDate).getTime();
    const deadlineTime = new Date(collectionDeadline).getTime();

    if (deadlineTime <= Date.now()) {
      setError('Collection deadline must be in the future.');
      return;
    }

    if (deadlineTime <= prepTime) {
      setError('Collection deadline must be set after the preparation date.');
      return;
    }

    try {
      setIsSubmitting(true);

      const currentNormTitle = normalizeTitle(title);
      let checkResult =
        cachedCheck &&
        cachedCheck.photoPublicId === uploadedPhoto.photoPublicId &&
        cachedCheck.titleNormalized === currentNormTitle &&
        cachedCheck.category === category
          ? cachedCheck
          : null;

      if (!checkResult) {
        const res = await api.donations.checkPhoto({
          photoToken: uploadedPhoto.photoToken,
          title: title.trim(),
          category,
        });
        checkResult = {
          photoPublicId: uploadedPhoto.photoPublicId,
          titleNormalized: currentNormTitle,
          category,
          matchStatus: res.matchStatus,
          isFood: res.isFood,
          suggestedTitle: res.suggestedTitle,
          suggestedCategory: res.suggestedCategory,
          reason: res.reason,
          warning: res.warning,
          checkToken: res.checkToken,
        };
        setCachedCheck(checkResult);
      }

      if (checkResult.matchStatus === 'MISMATCH') {
        setMismatchModal({
          isOpen: true,
          isFood: checkResult.isFood,
          suggestedTitle: checkResult.suggestedTitle,
          suggestedCategory: checkResult.suggestedCategory,
          reason: checkResult.reason,
          checkToken: checkResult.checkToken,
        });
        return;
      }

      await publishDonationWithToken(checkResult.checkToken, false);
    } catch (err: any) {
      setError(err.message || 'Failed to list food donation.');
      toast.error('Publication Failed', err.message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleEditAndFix = () => {
    setMismatchModal(null);
    setTimeout(() => {
      titleInputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      titleInputRef.current?.focus();
    }, 50);
  };

  const handleUseSuggestedAndFix = () => {
    if (mismatchModal?.suggestedTitle) {
      setTitle(mismatchModal.suggestedTitle);
    }
    if (mismatchModal?.suggestedCategory && categories.includes(mismatchModal.suggestedCategory)) {
      setCategory(mismatchModal.suggestedCategory);
    }
    setCachedCheck(null);
    setMismatchModal(null);
    toast.info('Updated from AI Suggestion', 'Click Publish to re-check and post.');
  };

  const handlePostAnywayFlagged = async () => {
    if (!mismatchModal) return;
    try {
      setIsSubmitting(true);
      await publishDonationWithToken(mismatchModal.checkToken, true);
      setMismatchModal(null);
    } catch (err: any) {
      setError(err.message || 'Failed to publish listing.');
      toast.error('Publication Failed', err.message);
      setMismatchModal(null);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 py-10">
      <Link
        to="/donor"
        className="inline-flex items-center text-xs font-bold text-slate-500 hover:text-forest mb-6 transition-colors group"
      >
        <ArrowLeft className="w-4 h-4 mr-1.5 group-hover:-translate-x-1 transition-transform" />
        Back to Donor Dashboard
      </Link>

      <motion.div
        initial={shouldReduceMotion ? {} : { opacity: 0, y: 15 }}
        animate={shouldReduceMotion ? {} : { opacity: 1, y: 0 }}
        className="bg-white rounded-3xl p-6 sm:p-10 border border-surface-200 shadow-soft-xl"
      >
        <div className="flex items-center space-x-3 mb-8 pb-6 border-b border-surface-100">
          <div className="w-12 h-12 rounded-2xl bg-forest text-mint flex items-center justify-center shadow-soft shrink-0">
            <UtensilsCrossed className="w-6 h-6 text-mint" />
          </div>
          <div>
            <h1 className="text-2xl sm:text-3xl font-extrabold text-forest tracking-tight">
              Create Surplus Food Donation
            </h1>
            <p className="text-xs sm:text-sm text-slate-500 mt-1">
              Upload a real photo of the food, confirm the details, and publish to verified NGOs.
            </p>
          </div>
        </div>

        {error && (
          <div className="mb-6 p-4 rounded-2xl bg-rose-50 border border-rose-200 text-rose-700 text-xs flex items-start space-x-3">
            <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        {/* Optional AI Smart Fill (outside <form> so Enter never auto-submits) */}
        <div className="mb-8 p-5 rounded-2xl bg-mint/30 border border-mint space-y-3">
          <div className="flex items-center space-x-2">
            <Sparkles className="w-4 h-4 text-forest shrink-0" />
            <h2 className="text-xs sm:text-sm font-extrabold text-forest uppercase tracking-wider">
              Smart Fill with AI (Optional)
            </h2>
          </div>
          <p className="text-xs text-darktext/80 leading-relaxed">
            Type one sentence in English or Hinglish to pre-fill title, category, quantity, preparation time, and deadline for your review. You can always fill the form manually below.
          </p>
          <p className="text-[11px] text-slate-600">
            Privacy note: do not enter personal phone numbers, emails, or street addresses here — text is processed by Google Gemini&apos;s free tier.
          </p>

          <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
            <input
              id="ai-smart-input"
              type="text"
              maxLength={500}
              placeholder="e.g. 25 plates of rajma chawal cooked at 1 pm today, pickup by 9 pm"
              value={aiSentence}
              onChange={(e) => setAiSentence(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleSmartFill();
                }
              }}
              className="flex-1 px-4 py-2.5 text-sm rounded-xl border border-surface-200 focus:outline-none focus:ring-2 focus:ring-forest bg-white"
            />
            <button
              type="button"
              disabled={aiLoading}
              onClick={handleSmartFill}
              className="px-5 py-2.5 text-xs font-bold text-mint bg-forest hover:bg-darkgreen rounded-xl transition-all shadow-soft disabled:opacity-50 shrink-0"
            >
              {aiLoading ? 'Filling...' : 'Fill Form'}
            </button>
          </div>

          {aiError && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs flex items-start space-x-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{aiError}</span>
            </div>
          )}

          {aiSummary && (
            <div className="p-3 rounded-xl bg-white border border-surface-200 text-xs text-darktext space-y-1">
              <div className="flex items-center space-x-1.5 font-bold text-forest">
                <CheckCircle2 className="w-4 h-4 text-freshgreen shrink-0" />
                <span>
                  AI filled {aiSummary.filledCount} of 5 fields — please review everything before publishing.
                </span>
              </div>
              {aiSummary.missingLabels.length > 0 && (
                <p className="text-slate-500">
                  Left empty to fill manually: {aiSummary.missingLabels.join(', ')}.
                </p>
              )}
              {aiSummary.warnings.map((w, idx) => (
                <p key={idx} className="text-orange font-medium">
                  {w}
                </p>
              ))}
            </div>
          )}
        </div>

        <form onSubmit={handleSubmit} className="space-y-8">
          {/* Step 1: Real Food Photo (Required) */}
          <div>
            <div className="flex items-center space-x-2 text-forest mb-2">
              <span className="w-6 h-6 rounded-full bg-mint text-forest flex items-center justify-center text-xs font-extrabold">
                1
              </span>
              <h2 className="text-sm font-extrabold uppercase tracking-wider text-darktext">
                Real Food Photo (Required) *
              </h2>
            </div>

            <div className="p-4 sm:p-5 rounded-2xl border-2 border-dashed border-surface-300 bg-surface-50/70 space-y-4">
              <p className="text-xs text-darktext/80 leading-relaxed">
                Take or upload a real photo of the actual food being donated. Stock images and AI-generated images are not allowed. Your photo is compressed and all GPS/location data is stripped before upload.
              </p>

              <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-[11px] text-amber-900 leading-relaxed">
                <strong>Privacy notice:</strong> Photos are sent to Google&apos;s AI to suggest a food name and check that it matches your title. Please do <strong>not</strong> include people, faces, IDs, or personal details in the photo. AI never judges food safety.
              </div>

              <input
                ref={fileInputRef}
                id="create-photo-input"
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={handlePhotoSelected}
                className="hidden"
              />
              <input
                ref={cameraInputRef}
                id="create-camera-input"
                type="file"
                accept="image/jpeg,image/png,image/webp"
                capture="environment"
                onChange={handlePhotoSelected}
                className="hidden"
              />

              {!uploadedPhoto ? (
                <div className="flex flex-col sm:flex-row gap-3">
                  <button
                    type="button"
                    disabled={photoUploading}
                    onClick={() => cameraInputRef.current?.click()}
                    className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-3.5 rounded-xl text-xs font-bold bg-forest text-mint hover:bg-darkgreen transition-all shadow-soft disabled:opacity-50"
                  >
                    <Camera className="w-4 h-4" />
                    {photoUploading ? 'Compressing & Uploading...' : 'Take Photo'}
                  </button>
                  <button
                    type="button"
                    disabled={photoUploading}
                    onClick={() => fileInputRef.current?.click()}
                    className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-3.5 rounded-xl text-xs font-bold bg-white text-forest border border-forest/30 hover:bg-mint/40 transition-all disabled:opacity-50"
                  >
                    <Upload className="w-4 h-4" />
                    {photoUploading ? 'Please wait...' : 'Upload Photo (JPG / PNG / WebP)'}
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-[220px_1fr] gap-4 items-start bg-white p-3.5 rounded-2xl border border-surface-200">
                  <div className="relative aspect-[4/3] rounded-xl overflow-hidden bg-surface-100">
                    <img
                      src={uploadedPhoto.imageUrl}
                      alt="Uploaded food preview"
                      className="w-full h-full object-cover"
                    />
                  </div>

                  <div className="space-y-3 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-bold text-forest">
                        <ShieldCheck className="w-4 h-4 text-freshgreen" />
                        Photo uploaded • location data stripped
                      </span>
                      <span className="text-[11px] text-slate-500">
                        {uploadedPhoto.dimensions} • {formatBytesKb(uploadedPhoto.originalBytes)} →{' '}
                        {formatBytesKb(uploadedPhoto.compressedBytes)}
                      </span>
                    </div>

                    {uploadedPhoto.aiSuggestion?.status === 'OK' ? (
                      uploadedPhoto.aiSuggestion.isFood === false ? (
                        <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 space-y-1">
                          <p className="font-bold flex items-center gap-1.5">
                            <AlertTriangle className="w-4 h-4 shrink-0" />
                            This photo may not show food.
                          </p>
                          {uploadedPhoto.aiSuggestion.reason && (
                            <p className="text-[11px]">{uploadedPhoto.aiSuggestion.reason}</p>
                          )}
                          <p className="text-[11px]">
                            Please replace it with a clear photo of the food item.
                          </p>
                        </div>
                      ) : (
                        <div className="p-3 rounded-xl bg-mint/30 border border-mint space-y-2">
                          <p className="font-bold text-forest flex items-center gap-1.5">
                            <Sparkles className="w-3.5 h-3.5 shrink-0" />
                            AI Suggestion: {uploadedPhoto.aiSuggestion.suggestedTitle || 'Food item'}
                            {uploadedPhoto.aiSuggestion.suggestedCategory
                              ? ` (${uploadedPhoto.aiSuggestion.suggestedCategory})`
                              : ''}
                          </p>
                          {uploadedPhoto.aiSuggestion.reason && (
                            <p className="text-[11px] text-darktext/75">
                              {uploadedPhoto.aiSuggestion.reason}
                            </p>
                          )}
                          {uploadedPhoto.aiSuggestion.suggestedTitle && (
                            <button
                              type="button"
                              onClick={applyAiSuggestion}
                              className="px-3 py-1.5 rounded-lg bg-forest text-mint text-[11px] font-bold hover:bg-darkgreen transition-colors"
                            >
                              Use Suggested Name & Category
                            </button>
                          )}
                        </div>
                      )
                    ) : (
                      <div className="p-3 rounded-xl bg-surface-50 border border-surface-200 text-slate-600 text-[11px]">
                        {uploadedPhoto.aiSuggestion?.warning ||
                          'AI suggestion is unavailable right now. Enter the food name manually (your listing will be marked "not AI-checked").'}
                      </div>
                    )}

                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={photoUploading}
                        onClick={() => fileInputRef.current?.click()}
                        className="px-3 py-1.5 rounded-lg border border-surface-200 text-darktext font-semibold hover:bg-surface-50"
                      >
                        Replace Photo
                      </button>
                      <button
                        type="button"
                        onClick={handleRemovePhoto}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-rose-600 hover:bg-rose-50 font-semibold"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Remove
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {photoError && (
                <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs flex items-start space-x-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{photoError}</span>
                </div>
              )}
            </div>
          </div>

          {/* Step 2: Item Details */}
          <div className="pt-6 border-t border-surface-100">
            <div className="flex items-center space-x-2 text-forest mb-4">
              <span className="w-6 h-6 rounded-full bg-mint text-forest flex items-center justify-center text-xs font-extrabold">
                2
              </span>
              <h2 className="text-sm font-extrabold uppercase tracking-wider text-darktext">
                Food Classification & Details
              </h2>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="sm:col-span-2">
                <label htmlFor="create-title" className="block text-xs font-bold text-darktext mb-1">
                  Food Item Name / Title *
                </label>
                <input
                  ref={titleInputRef}
                  id="create-title"
                  type="text"
                  required
                  placeholder="e.g. 50 Servings Fresh Vegetable Biryani & Raita"
                  value={title}
                  onChange={(e) => {
                    setTitle(e.target.value);
                    setCachedCheck(null);
                  }}
                  className="w-full px-4 py-2.5 text-sm rounded-xl border border-surface-200 focus:outline-none focus:ring-2 focus:ring-forest bg-surface-50/50"
                />
              </div>

              <div>
                <label htmlFor="create-category" className="block text-xs font-bold text-darktext mb-1">
                  Food Category *
                </label>
                <select
                  id="create-category"
                  value={category}
                  onChange={(e) => {
                    setCategory(e.target.value);
                    setCachedCheck(null);
                  }}
                  className="w-full px-4 py-2.5 text-sm rounded-xl border border-surface-200 focus:outline-none focus:ring-2 focus:ring-forest bg-surface-50/50"
                >
                  {categories.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="create-quantity" className="block text-xs font-bold text-darktext mb-1">
                  Quantity & Packaging *
                </label>
                <input
                  id="create-quantity"
                  type="text"
                  required
                  placeholder="e.g. 50 Meal Boxes or 25 kg in 2 crates"
                  value={quantity}
                  onChange={(e) => setQuantity(e.target.value)}
                  className="w-full px-4 py-2.5 text-sm rounded-xl border border-surface-200 focus:outline-none focus:ring-2 focus:ring-forest bg-surface-50/50"
                />
              </div>

              <div className="sm:col-span-2">
                <label htmlFor="create-desc" className="block text-xs font-bold text-darktext mb-1">
                  Description & Ingredients *
                </label>
                <textarea
                  id="create-desc"
                  rows={3}
                  required
                  placeholder="Describe meal contents, packaging condition, how it was prepared, and any allergen warnings..."
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="w-full px-4 py-2.5 text-sm rounded-xl border border-surface-200 focus:outline-none focus:ring-2 focus:ring-forest bg-surface-50/50 resize-none"
                />
              </div>

              <div>
                <label htmlFor="create-dietary" className="block text-xs font-bold text-darktext mb-1">
                  Dietary Information
                </label>
                <input
                  id="create-dietary"
                  type="text"
                  placeholder="e.g. Vegetarian, Halal, Nut-Free, Contains Dairy"
                  value={dietaryInfo}
                  onChange={(e) => setDietaryInfo(e.target.value)}
                  className="w-full px-4 py-2.5 text-sm rounded-xl border border-surface-200 focus:outline-none focus:ring-2 focus:ring-forest bg-surface-50/50"
                />
              </div>

              <div>
                <label htmlFor="create-storage" className="block text-xs font-bold text-darktext mb-1">
                  Storage Condition
                </label>
                <select
                  id="create-storage"
                  value={storageRequirement}
                  onChange={(e) => setStorageRequirement(e.target.value)}
                  className="w-full px-4 py-2.5 text-sm rounded-xl border border-surface-200 focus:outline-none focus:ring-2 focus:ring-forest bg-surface-50/50"
                >
                  <option value="Ambient Room Temperature">Ambient Room Temperature</option>
                  <option value="Refrigerate Below 4°C">Refrigerate Below 4°C</option>
                  <option value="Hot Hold Above 65°C">Hot Hold Above 65°C</option>
                  <option value="Frozen Below -18°C">Frozen Below -18°C</option>
                </select>
              </div>
            </div>
          </div>

          {/* Step 3: Freshness & Timing */}
          <div className="pt-6 border-t border-surface-100">
            <div className="flex items-center space-x-2 text-forest mb-4">
              <span className="w-6 h-6 rounded-full bg-mint text-forest flex items-center justify-center text-xs font-extrabold">
                3
              </span>
              <h2 className="text-sm font-extrabold uppercase tracking-wider text-darktext">
                Freshness Window & Strict Expiration
              </h2>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="create-prep-time" className="block text-xs font-bold text-darktext mb-1">
                  Preparation Date & Time *
                </label>
                <input
                  id="create-prep-time"
                  type="datetime-local"
                  required
                  value={preparationDate}
                  onChange={(e) => setPreparationDate(e.target.value)}
                  className="w-full px-4 py-2.5 text-sm rounded-xl border border-surface-200 focus:outline-none focus:ring-2 focus:ring-forest bg-surface-50/50"
                />
              </div>

              <div>
                <label htmlFor="create-deadline" className="block text-xs font-bold text-darktext mb-1">
                  Collection Deadline (Strict Expiry) *
                </label>
                <input
                  id="create-deadline"
                  type="datetime-local"
                  required
                  value={collectionDeadline}
                  onChange={(e) => setCollectionDeadline(e.target.value)}
                  className="w-full px-4 py-2.5 text-sm rounded-xl border border-surface-200 focus:outline-none focus:ring-2 focus:ring-forest bg-surface-50/50"
                />
                <p className="text-[11px] text-slate-400 mt-1">
                  Listings automatically lock and expire after this deadline.
                </p>
              </div>
            </div>
          </div>

          {/* Step 4: Location */}
          <div className="pt-6 border-t border-surface-100">
            <div className="flex items-center space-x-2 text-forest mb-4">
              <span className="w-6 h-6 rounded-full bg-mint text-forest flex items-center justify-center text-xs font-extrabold">
                4
              </span>
              <h2 className="text-sm font-extrabold uppercase tracking-wider text-darktext">
                Pickup Logistics & Access
              </h2>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="sm:col-span-2">
                <label htmlFor="create-pickup-loc" className="block text-xs font-bold text-darktext mb-1">
                  Pickup Street Address *
                </label>
                <input
                  id="create-pickup-loc"
                  type="text"
                  required
                  placeholder="e.g. 452 Elm Street, Downtown Dining District"
                  value={pickupLocation}
                  onChange={(e) => setPickupLocation(e.target.value)}
                  className="w-full px-4 py-2.5 text-sm rounded-xl border border-surface-200 focus:outline-none focus:ring-2 focus:ring-forest bg-surface-50/50"
                />
              </div>

              <div className="sm:col-span-2">
                <label htmlFor="create-instructions" className="block text-xs font-bold text-darktext mb-1">
                  Driver Instructions & Building Entry
                </label>
                <input
                  id="create-instructions"
                  type="text"
                  placeholder="e.g. Ring back kitchen buzzer; ask for duty chef"
                  value={pickupInstructions}
                  onChange={(e) => setPickupInstructions(e.target.value)}
                  className="w-full px-4 py-2.5 text-sm rounded-xl border border-surface-200 focus:outline-none focus:ring-2 focus:ring-forest bg-surface-50/50"
                />
              </div>
            </div>
          </div>

          {/* Submit Action */}
          <div className="pt-6 border-t border-surface-100 flex flex-col-reverse sm:flex-row sm:items-center justify-end gap-2.5 sm:gap-3">
            <Link
              to="/donor"
              className="w-full sm:w-auto text-center px-5 py-3 min-h-[44px] flex items-center justify-center text-xs font-bold text-slate-600 hover:bg-surface-100 rounded-xl transition-colors"
            >
              Cancel
            </Link>
            <button
              type="submit"
              disabled={isSubmitting || photoUploading}
              className="w-full sm:w-auto px-8 py-3.5 min-h-[46px] text-xs sm:text-sm font-bold text-mint bg-forest hover:bg-darkgreen rounded-2xl transition-all shadow-soft-lg active:scale-95 disabled:opacity-50"
            >
              {isSubmitting ? 'Checking photo & publishing...' : 'Publish Food Donation'}
            </button>
          </div>
        </form>
      </motion.div>

      {/* Photo / Title Mismatch Modal */}
      <Modal
        isOpen={!!mismatchModal?.isOpen}
        onClose={() => setMismatchModal(null)}
        title="Photo May Not Match Food Name"
        subtitle="Please review before publishing."
      >
        {mismatchModal && (
          <div className="space-y-4 text-xs sm:text-sm text-darktext">
            {uploadedPhoto && (
              <div className="aspect-[16/9] rounded-2xl overflow-hidden bg-surface-100">
                <img
                  src={uploadedPhoto.imageUrl}
                  alt="Uploaded food"
                  className="w-full h-full object-cover"
                />
              </div>
            )}

            <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-200 space-y-1.5">
              <p className="font-bold text-amber-900 flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                {mismatchModal.isFood === false
                  ? 'This photo does not appear to show food.'
                  : 'The photo looks different from what you typed.'}
              </p>
              {mismatchModal.reason && (
                <p className="text-xs text-amber-800">{mismatchModal.reason}</p>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div className="p-3 rounded-xl bg-surface-50 border border-surface-200">
                <span className="text-slate-400 font-bold uppercase text-[10px]">You typed</span>
                <p className="font-bold mt-0.5">{title}</p>
                <p className="text-slate-500">{category}</p>
              </div>
              <div className="p-3 rounded-xl bg-mint/25 border border-mint">
                <span className="text-forest/70 font-bold uppercase text-[10px]">AI saw</span>
                <p className="font-bold text-forest mt-0.5">
                  {mismatchModal.suggestedTitle || 'Unclear / not food'}
                </p>
                <p className="text-slate-600">{mismatchModal.suggestedCategory || '—'}</p>
              </div>
            </div>

            {mismatchModal.suggestedTitle && mismatchModal.isFood !== false && (
              <button
                type="button"
                onClick={handleUseSuggestedAndFix}
                className="w-full px-4 py-2 rounded-xl text-xs font-bold bg-mint/40 text-forest hover:bg-mint/70 transition-colors"
              >
                Use AI suggestion (&ldquo;{mismatchModal.suggestedTitle}&rdquo;)
              </button>
            )}

            <p className="text-[11px] text-slate-500">
              AI only checks whether the photo matches the name — it never judges food safety.
            </p>

            <div className="flex flex-col-reverse sm:flex-row justify-end gap-2.5 pt-2 border-t border-surface-100">
              <button
                type="button"
                disabled={isSubmitting}
                onClick={handlePostAnywayFlagged}
                className="px-4 py-2.5 rounded-xl text-xs font-bold border border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100 transition-colors"
              >
                {isSubmitting ? 'Posting...' : 'Post anyway (flagged for admin)'}
              </button>
              <button
                type="button"
                onClick={handleEditAndFix}
                className="px-5 py-2.5 rounded-xl text-xs font-bold bg-forest text-mint hover:bg-darkgreen transition-colors"
              >
                Edit &amp; fix
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};
