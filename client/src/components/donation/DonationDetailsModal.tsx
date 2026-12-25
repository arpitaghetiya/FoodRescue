import React from 'react';
import { Donation } from '../../types';
import { Modal } from '../common/Modal';
import { Clock, MapPin } from 'lucide-react';

interface DonationDetailsModalProps {
  donation: Donation | null;
  onClose: () => void;
  canRequest?: boolean;
  onRequest?: (donation: Donation) => void;
}

export const DonationDetailsModal: React.FC<DonationDetailsModalProps> = ({
  donation,
  onClose,
  canRequest = false,
  onRequest,
}) => {
  return (
    <Modal
      isOpen={!!donation}
      onClose={onClose}
      title={donation?.title || 'Food Listing Details'}
      subtitle={`Posted by ${donation?.donor?.organization || donation?.donor?.name || 'Verified Food Donor'}`}
    >
      {donation && (
        <div className="space-y-5 text-xs sm:text-sm text-darktext">
          {donation.imageUrl && (
            <div className="aspect-[16/9] rounded-2xl overflow-hidden bg-surface-100">
              <img
                src={donation.imageUrl}
                alt={donation.title}
                className="w-full h-full object-cover"
              />
            </div>
          )}

          <div className="grid grid-cols-2 gap-3 bg-surface-50 p-4 rounded-2xl border border-surface-200">
            <div>
              <span className="text-slate-400 text-xs">Category:</span>
              <p className="font-bold text-darktext">{donation.category}</p>
            </div>
            <div>
              <span className="text-slate-400 text-xs">Quantity:</span>
              <p className="font-bold text-darktext">{donation.quantity}</p>
            </div>
            <div>
              <span className="text-slate-400 text-xs">Dietary:</span>
              <p className="font-bold text-darktext">{donation.dietaryInfo || 'Standard'}</p>
            </div>
            <div>
              <span className="text-slate-400 text-xs">Storage:</span>
              <p className="font-bold text-darktext">{donation.storageRequirement || 'Ambient'}</p>
            </div>
          </div>

          <div>
            <span className="text-slate-400 text-xs font-bold uppercase">Description:</span>
            <p className="text-slate-600 mt-1 leading-relaxed">{donation.description}</p>
          </div>

          {donation.aiMatchStatus === 'NOT_CHECKED' && (
            <div className="p-3 rounded-xl bg-surface-50 border border-surface-200 text-[11px] text-slate-600">
              Photo status: <strong>Not AI-checked</strong> (posted manually without AI photo matching). AI never checks food safety.
            </div>
          )}
          {donation.aiMatchStatus === 'MATCH' && (
            <div className="p-3 rounded-xl bg-mint/30 border border-mint text-[11px] text-forest">
              Photo matched the food title via AI. <strong>Note:</strong> AI only checks name/photo match — never food safety.
            </div>
          )}
          {donation.aiMatchStatus === 'MISMATCH' && (
            <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-[11px] text-amber-800">
              Photo was flagged as a possible name mismatch and queued for admin review.
            </div>
          )}

          <div className="pt-3 border-t border-surface-100 space-y-2 text-xs">
            <div className="flex items-center">
              <Clock className="w-4 h-4 mr-2 text-orange shrink-0" />
              <span>
                Must collect before:{' '}
                <strong>{new Date(donation.collectionDeadline).toLocaleString()}</strong>
              </span>
            </div>
            {donation.pickupLocation && (
              <div className="flex items-center">
                <MapPin className="w-4 h-4 mr-2 text-darkgreen shrink-0" />
                <span>{donation.pickupLocation}</span>
              </div>
            )}
          </div>

          <div className="pt-4 flex justify-end space-x-2.5 border-t border-surface-100">
            <button
              type="button"
              onClick={onClose}
              className="px-5 py-2.5 text-xs font-bold text-slate-600 hover:bg-surface-100 rounded-xl"
            >
              Close
            </button>
            {canRequest && onRequest && donation.status === 'AVAILABLE' && (
              <button
                type="button"
                onClick={() => {
                  const target = donation;
                  onClose();
                  onRequest(target);
                }}
                className="px-6 py-2.5 text-xs font-bold text-mint bg-forest hover:bg-darkgreen rounded-xl shadow-soft"
              >
                Request This Food
              </button>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
};
