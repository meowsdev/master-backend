import { Injectable } from '@nestjs/common';
import { RAW_DISTRICTS, RAW_UPAZILAS } from './bangladesh-locations.data';

export interface DivisionOption {
  id: number;
  name: string;
  bnName: string;
}

export interface DistrictOption {
  id: number;
  name: string;
  bnName: string;
  /** The division the district is in (added for staff location filters; older clients ignore it). */
  divisionId?: number;
}

export interface UpazilaOption {
  id: number;
  name: string;
  bnName: string;
  districtId: number;
}

/** Bangladesh's 8 divisions, ids as in the same nuhil dataset. */
const DIVISIONS: DivisionOption[] = [
  { id: 1, name: 'Chattogram', bnName: 'চট্টগ্রাম' },
  { id: 2, name: 'Rajshahi', bnName: 'রাজশাহী' },
  { id: 3, name: 'Khulna', bnName: 'খুলনা' },
  { id: 4, name: 'Barishal', bnName: 'বরিশাল' },
  { id: 5, name: 'Sylhet', bnName: 'সিলেট' },
  { id: 6, name: 'Dhaka', bnName: 'ঢাকা' },
  { id: 7, name: 'Rangpur', bnName: 'রংপুর' },
  { id: 8, name: 'Mymensingh', bnName: 'ময়মনসিংহ' },
];

/** District id ranges per division (the dataset numbers districts division by division). */
const DIVISION_OF_DISTRICT: [number, number, number][] = [
  [1, 11, 1],
  [12, 19, 2],
  [20, 29, 3],
  [30, 35, 4],
  [36, 39, 5],
  [40, 52, 6],
  [53, 60, 7],
  [61, 64, 8],
];

const divisionIdOf = (districtId: number): number | undefined =>
  DIVISION_OF_DISTRICT.find(
    ([from, to]) => districtId >= from && districtId <= to,
  )?.[2];

const parseRecords = (raw: string): string[][] =>
  raw
    .split(';')
    .map((record) => record.trim())
    .filter(Boolean)
    .map((record) => record.split('|'));

/**
 * Read-only reference data for the sign-up form. The backend is the authority
 * on which district/upazila pairs are valid; the client only renders them.
 */
@Injectable()
export class LocationsService {
  private readonly districts: DistrictOption[] = parseRecords(
    RAW_DISTRICTS,
  ).map(([id, name, bnName]) => ({
    id: Number(id),
    name,
    bnName,
    divisionId: divisionIdOf(Number(id)),
  }));

  private readonly upazilas: UpazilaOption[] = parseRecords(RAW_UPAZILAS).map(
    ([id, districtId, name, bnName]) => ({
      id: Number(id),
      districtId: Number(districtId),
      name,
      bnName,
    }),
  );

  getDivisions(): DivisionOption[] {
    return DIVISIONS;
  }

  getDistricts(): DistrictOption[] {
    return this.districts;
  }

  getUpazilas(districtId: number): UpazilaOption[] {
    return this.upazilas.filter((upazila) => upazila.districtId === districtId);
  }

  /** True only when the upazila exists AND belongs to the given district. */
  isValidLocation(districtId: number, upazilaId: number): boolean {
    return this.upazilas.some(
      (upazila) =>
        upazila.id === upazilaId && upazila.districtId === districtId,
    );
  }
}
